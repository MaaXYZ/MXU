/** 检测 focus 日志正文中的 Markdown、HTML、多行内容或链接。 */
export function hasRichTextFeatures(text: string): boolean {
  return (
    /[*_`#\[\]!]/.test(text) || // Markdown 语法
    text.includes('\n') || // 多行内容
    /<[a-z][\s\S]*?>/i.test(text) || // HTML 标签
    /https?:\/\/\S+/.test(text) // URL
  );
}

/** 系统通知和推送均使用纯文本，保留换行和块级元素之间的间隔。 */
export function htmlToPlainText(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.body.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
  doc.body
    .querySelectorAll('p, div, li, tr, h1, h2, h3, h4, h5, h6, blockquote, pre')
    .forEach((el) => el.after('\n'));
  return (doc.body.textContent ?? '')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
