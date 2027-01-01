use bytes::Bytes;
use reqwest::header::{
    HeaderValue, ACCEPT_ENCODING, CONTENT_ENCODING, CONTENT_RANGE, ETAG, IF_RANGE, RANGE,
    RETRY_AFTER,
};
use reqwest::{Client, Response, StatusCode};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tokio::sync::mpsc::Sender;
use tokio::time::timeout;

const MAX_RETRIES: usize = 3;
const RETRY_DELAY: Duration = Duration::from_secs(1);

fn retry_after(value: &HeaderValue) -> Option<Duration> {
    let value = value.to_str().ok()?.trim();
    if let Ok(seconds) = value.parse::<u64>() {
        return Some(Duration::from_secs(seconds));
    }
    let date = chrono::DateTime::parse_from_rfc2822(value).ok()?;
    date.signed_duration_since(chrono::Utc::now()).to_std().ok()
}

pub(super) async fn run_until_cancelled(
    transfer: impl std::future::Future<Output = Result<(), String>>,
    deadline: tokio::time::Instant,
    cancelled: impl Fn() -> bool,
) -> Result<(), String> {
    tokio::select! {
        result = tokio::time::timeout_at(deadline, transfer) => {
            result.map_err(|e| e.to_string())?
        }
        _ = async {
            while !cancelled() {
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        } => Err("下载已取消".to_string()),
    }
}

// 只续传具有强验证器、已知长度、未经编码的完整响应。
fn identity(response: &Response) -> Option<(HeaderValue, u64)> {
    let headers = response.headers();
    let etag = headers.get(ETAG)?;
    let value = etag.to_str().ok()?;
    if response.status() != StatusCode::OK
        || headers.contains_key(CONTENT_ENCODING)
        || headers.contains_key(CONTENT_RANGE)
        || value.len() < 2
        || !value.starts_with('"')
        || !value.ends_with('"')
        || value[1..value.len() - 1].contains(['"', ' '])
    {
        return None;
    }
    Some((etag.clone(), response.content_length()?))
}

pub(super) async fn receive(
    client: &Client,
    mut response: Response,
    writer: &Sender<Bytes>,
    progress: &AtomicU64,
    idle: Duration,
) -> Result<(), String> {
    let original = identity(&response);
    // 强 ETag 仅在同一资源内有效。固定首次重定向后的完整 URL（包括查询参数）。
    let resource = response.url().clone();
    let mut offset = 0;
    let mut retries = 0;
    loop {
        // 仅限制等待读取的时间，磁盘写入背压不计入网络超时。
        let failure = match timeout(idle, response.chunk()).await {
            Ok(Ok(Some(chunk))) => {
                let len = chunk.len() as u64;
                writer
                    .send(chunk)
                    .await
                    .map_err(|_| "磁盘写入线程异常退出")?;
                offset += len;
                progress.store(offset, Ordering::Relaxed);
                continue;
            }
            Ok(Ok(None)) => return Ok(()),
            Ok(Err(err)) => err.without_url().to_string(),
            Err(err) => err.to_string(),
        };
        drop(response);
        let Some((etag, size)) = &original else {
            return Err(format!("下载数据失败: {failure}"));
        };
        if offset == 0 || offset >= *size || retries == MAX_RETRIES {
            return Err(format!("下载数据失败: {failure}"));
        }
        let expected = format!("bytes {offset}-{}/{size}", size - 1);
        let mut delay = RETRY_DELAY;
        loop {
            retries += 1;
            log::warn!("[下载] {failure}, 从 {offset} 字节重试 ({retries}/{MAX_RETRIES})");
            tokio::time::sleep(delay).await;
            delay = RETRY_DELAY;
            let request = client
                .get(resource.clone())
                .header(ACCEPT_ENCODING, "identity")
                .header(RANGE, format!("bytes={offset}-"))
                .header(IF_RANGE, etag.clone());
            let next = match timeout(idle, request.send()).await {
                Ok(Ok(next)) => next,
                Ok(Err(e)) if retries == MAX_RETRIES => {
                    return Err(format!("请求失败: {}", e.without_url()))
                }
                Err(e) if retries == MAX_RETRIES => return Err(format!("请求失败: {e}")),
                _ => continue,
            };
            if next.url() != &resource {
                log::warn!("[下载] 续传目标发生变化，停止追加");
                return Err(format!("下载数据失败: {failure}"));
            }
            let status = next.status();
            if matches!(
                status,
                StatusCode::REQUEST_TIMEOUT
                    | StatusCode::TOO_MANY_REQUESTS
                    | StatusCode::INTERNAL_SERVER_ERROR
                    | StatusCode::BAD_GATEWAY
                    | StatusCode::SERVICE_UNAVAILABLE
                    | StatusCode::GATEWAY_TIMEOUT
            ) && retries < MAX_RETRIES
            {
                if let Some(wait) = next.headers().get(RETRY_AFTER).and_then(retry_after) {
                    delay = delay.max(wait);
                }
                log::warn!("[下载] 续传收到 HTTP {status}，将在 {delay:?} 后重试");
                continue;
            }
            if !status.is_success() {
                return Err(format!("HTTP 错误: {status}"));
            }
            // If-Range 失配或服务器忽略 Range 时可能返回 200，绝不能直接追加。
            let headers = next.headers();
            if status != StatusCode::PARTIAL_CONTENT
                || headers.get(ETAG) != Some(etag)
                || headers.contains_key(CONTENT_ENCODING)
                || headers.get(CONTENT_RANGE).and_then(|h| h.to_str().ok())
                    != Some(expected.as_str())
                || next.content_length() != Some(size - offset)
            {
                return Err(format!("下载数据失败: {failure}"));
            }
            response = next;
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use tokio::net::{TcpListener, TcpStream};

    async fn serve(listener: &TcpListener, reply: &str) -> (TcpStream, String) {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut input = BufReader::new(&mut socket);
        let mut headers = String::new();
        while !headers.ends_with("\r\n\r\n") {
            assert!(input.read_line(&mut headers).await.unwrap() > 0);
        }
        socket.write_all(reply.as_bytes()).await.unwrap();
        (socket, headers.to_ascii_lowercase())
    }

    const FIRST: &str = "HTTP/1.1 200 OK\r\nContent-Length: 6\r\nETag: \"v1\"\r\n\r\nabc";
    const REST: &str = "HTTP/1.1 206 Partial Content\r\nContent-Length: 3\r\nContent-Range: bytes 3-5/6\r\nETag: \"v1\"\r\n\r\ndef";
    const BUSY: &str =
        "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
    const MOVED: &str = "HTTP/1.1 302 Found\r\nLocation: /file?id=2\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";

    async fn run(first: &str, replies: &[&str]) -> (bool, Vec<u8>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/entry", listener.local_addr().unwrap());
        let server = async {
            let (_, entry) = serve(&listener, &MOVED.replace("id=2", "id=1")).await;
            assert!(entry.starts_with("get /entry "));
            // 保持首个连接打开，模拟收到部分响应体后不再传输。
            let (stalled, initial) = serve(&listener, first).await;
            assert!(initial.starts_with("get /file?id=1 "));
            for (index, reply) in replies.iter().enumerate() {
                let (_, headers) = serve(&listener, reply).await;
                if index == 0 {
                    assert!(headers.starts_with("get /file?id=1 "));
                }
                assert!(headers.contains("range: bytes=3-\r\n"));
                assert!(headers.contains("if-range: \"v1\"\r\n"));
            }
            stalled
        };
        let transfer = async {
            let client = Client::builder().no_proxy().build().unwrap();
            let response = client.get(&url).send().await.unwrap();
            let (tx, mut rx) = tokio::sync::mpsc::channel(16);
            let progress = AtomicU64::new(0);
            let result = receive(
                &client,
                response,
                &tx,
                &progress,
                Duration::from_millis(500),
            )
            .await;
            drop(tx);
            let mut data = Vec::new();
            while let Some(chunk) = rx.recv().await {
                data.extend_from_slice(&chunk);
            }
            assert_eq!(progress.load(Ordering::Relaxed), data.len() as u64);
            (result.is_ok(), data)
        };
        timeout(Duration::from_secs(10), async {
            let (_stalled, result) = tokio::join!(server, transfer);
            assert!(timeout(Duration::from_millis(50), listener.accept())
                .await
                .is_err());
            result
        })
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn cancels_pending_read_before_deadline() {
        let start = tokio::time::Instant::now();
        let pending = run_until_cancelled(
            std::future::pending(),
            start + Duration::from_secs(30),
            || start.elapsed() >= Duration::from_millis(50),
        );
        let result = timeout(Duration::from_secs(2), pending).await.unwrap();
        assert_eq!(result.unwrap_err(), "下载已取消");
    }

    #[tokio::test]
    async fn complete_body_needs_no_validator() {
        let reply = "HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\nabc";
        assert_eq!(run(reply, &[]).await, (true, b"abc".to_vec()));
    }

    #[tokio::test]
    async fn resumes_stalled_body_without_duplicate_bytes() {
        assert_eq!(run(FIRST, &[REST]).await, (true, b"abcdef".to_vec()));
    }

    #[tokio::test]
    async fn rejects_redirect_with_same_etag_and_size() {
        let other = REST.replace("def", "XYZ");
        assert_eq!(run(FIRST, &[MOVED, &other]).await, (false, b"abc".to_vec()));
    }

    #[tokio::test]
    async fn retries_temporary_http_failure_at_same_offset() {
        assert_eq!(run(FIRST, &[BUSY, REST]).await, (true, b"abcdef".to_vec()));
    }

    #[tokio::test]
    async fn temporary_http_failures_share_body_retry_budget() {
        let truncated = REST.trim_end_matches("def");
        assert_eq!(
            run(FIRST, &[BUSY, truncated, BUSY]).await,
            (false, b"abc".to_vec())
        );
    }

    #[tokio::test]
    async fn permanent_http_failure_stops_immediately() {
        let missing = "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n";
        assert_eq!(run(FIRST, &[missing]).await, (false, b"abc".to_vec()));
    }

    #[test]
    fn parses_retry_after_seconds_and_http_date() {
        assert_eq!(
            retry_after(&HeaderValue::from_static("12")),
            Some(Duration::from_secs(12))
        );
        assert!(retry_after(&HeaderValue::from_static("invalid")).is_none());
        let date = (chrono::Utc::now() + chrono::Duration::minutes(1))
            .format("%a, %d %b %Y %H:%M:%S GMT")
            .to_string();
        let wait = retry_after(&HeaderValue::from_str(&date).unwrap()).unwrap();
        assert!((55..=60).contains(&wait.as_secs()));
    }

    #[tokio::test]
    async fn rejects_ignored_range_changed_file_and_wrong_offset() {
        for reply in [
            format!("{FIRST}def"),
            REST.replace("v1", "v2"),
            REST.replace("3-5/6", "2-4/6"),
            REST.replace("3-5/6", "3-5/7"),
        ] {
            assert_eq!(run(FIRST, &[&reply]).await, (false, b"abc".to_vec()));
        }
    }

    #[tokio::test]
    async fn weak_etag_cannot_resume() {
        assert_eq!(
            run(&FIRST.replace("\"v1\"", "W/\"v1\""), &[]).await,
            (false, b"abc".to_vec())
        );
    }

    #[tokio::test]
    async fn limits_retries_on_repeated_body_errors() {
        let truncated = REST.trim_end_matches("def");
        assert_eq!(run(FIRST, &[truncated; 3]).await, (false, b"abc".to_vec()));
    }
}
