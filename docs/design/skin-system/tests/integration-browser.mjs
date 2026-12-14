import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright';

// Exercise the actual App/settings, with a simulated Maa backend and no device commands.
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const output = process.env.SKIN_INTEGRATION_OUTPUT;
if (output) fs.mkdirSync(output, { recursive: true });
const server = await createServer({
  root,
  server: { host: '127.0.0.1', port: 0, strictPort: false, watch: null, hmr: false },
});
let browser;
const checks = [];
const skins = ['deepseek', 'naiwa'];
const characterSkins = [...skins, 'gugugaga'];
const sampleTasks = [
  { name: 'StartUp', label: '开始唤醒', description: '启动应用并进入主界面。' },
  { name: 'Award', label: '领取奖励', description: '收取每日登录与邮件奖励。' },
  { name: 'Fight', label: '日常行动', description: '按已保存的计划完成日常任务。' },
  { name: 'Recruit', label: '公开招募', description: '处理招募标签与已完成的招募。' },
  { name: 'Infrastructure', label: '基建换班', description: '安排生产与休息中的干员。' },
  { name: 'Mission', label: '领取任务奖励', description: '收取已完成任务的奖励。' },
].map((task) => ({ ...task, entry: task.name }));
try {
  await server.listen();
  browser = await chromium.launch({
    headless: true,
    executablePath:
      process.env.CHROMIUM_PATH ||
      (fs.existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined),
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 }, locale: 'zh-CN' });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  // The mock owns the latest saved config and the runtime facts used by the motion fixture.
  let backendConfigSnapshot = null;
  let backendTaskInstances = {};
  await page.routeWebSocket('**/api/ws', () => {});
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    let body = {};
    if (url.pathname === '/api/interface') {
      body = {
        interface: {
          interface_version: 2,
          name: 'MXU',
          label: '日常助手',
          version: '0.0.0-dev',
          task: sampleTasks,
          resource: [{ name: 'daily', label: '日常资源', path: ['resource'] }],
          controller: [{ name: 'adb', label: 'Android', type: 'Adb' }],
        },
        translations: {},
        basePath: '',
        dataPath: '',
        backendOS: 'linux',
      };
    } else if (url.pathname === '/api/config/snapshot') {
      body = backendConfigSnapshot ?? {
        revision: 'fixture-1',
        config: {
          version: '1.0',
          instances: [],
          settings: {
            theme: 'dark',
            accentColor: 'deepsea',
            language: 'zh-CN',
            skinId: 'naiwa',
            skinReducedMotion: false,
            onboardingCompleted: true,
          },
        },
      };
    } else if (url.pathname === '/api/config' && route.request().method() === 'PUT') {
      backendConfigSnapshot = {
        revision: 'fixture-2',
        config: route.request().postDataJSON().config,
      };
      body = backendConfigSnapshot;
    } else if (url.pathname.endsWith('/screenshot')) {
      body = {
        dataUrl:
          'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9S8AAAAASUVORK5CYII=',
      };
    } else if (url.pathname === '/api/maa/state') {
      body = {
        instances: backendTaskInstances,
        cached_adb_devices: [],
        cached_win32_windows: [],
        cached_wlroots_sockets: [],
        cached_gamescope_instances: [],
      };
    } else if (url.pathname === '/api/maa/initialized') {
      body = { initialized: true, version: '5.0.0' };
    } else if (url.pathname === '/api/focus/pending') body = [];
    await route.fulfill({ json: body });
  });
  const base = server.resolvedUrls.local[0];

  const slot = (name) => page.locator(`[data-skin-slot="${name}"]:visible`);
  const companion = slot('companion');
  const preview = page.locator('.builtin-skin--preview');
  const settings = page.getByTitle('设置', { exact: true });
  const reducedMotion = page.getByRole('checkbox', { name: '减少皮肤动效', exact: true });
  const toMain = () =>
    page.evaluate(async () =>
      (await import('/src/stores/appStore.ts')).useAppStore.getState().setCurrentPage('main'),
    );
  const waitForMotion = (motion) =>
    page.waitForFunction((value) => document.body.dataset.skinMotion === value, motion);
  const takeScreenshot = async (name) => {
    if (!output) return;
    await page.mouse.move(0, 0);
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all([...document.images].map((image) => image.decode().catch(() => {})));
    });
    await page.screenshot({ path: path.join(output, name), animations: 'disabled' });
  };
  await page.goto(base);
  await companion.waitFor();
  assert.equal(await companion.getAttribute('data-builtin-skin'), 'naiwa');
  assert(await page.locator('html').evaluate((element) => element.classList.contains('dark')));
  checks.push('startup restores the saved frog skin and dark theme even without saved instances');
  await settings.click();
  await page.getByRole('button', { name: '蓝色大肥鱼', exact: true }).click();
  await preview.getByRole('button', { name: '投喂白饭', exact: true }).click();
  const clipPlaying = (region) =>
    page.waitForFunction((selector) => {
      const clip = document.querySelector(`${selector} video`);
      return clip && clip.muted && !clip.paused && clip.currentTime > 0.1;
    }, region);
  await clipPlaying('.builtin-skin--preview');
  await reducedMotion.check();
  await page.waitForFunction(() => document.querySelector('.builtin-skin--preview video').paused);
  await reducedMotion.uncheck();
  const chooseFrog = page.getByRole('button', { name: '奶蛙', exact: true });
  await chooseFrog.click();
  assert.equal(await chooseFrog.getAttribute('aria-pressed'), 'true');
  await preview.getByRole('button', { name: '播放大笑', exact: true }).click();
  await clipPlaying('.builtin-skin--preview');
  assert.equal(await preview.getAttribute('data-interacting'), 'true');
  await page.locator('#settings-skin-label').scrollIntoViewIfNeeded();
  await takeScreenshot('settings-skins.png');
  checks.push(
    'settings previews both characters, including silent rice footage and the motion setting',
  );
  await page.reload();
  await companion.waitFor();
  assert.equal(await companion.getAttribute('data-builtin-skin'), 'naiwa');
  assert(await page.locator('html').evaluate((element) => element.classList.contains('dark')));
  assert.deepEqual(
    await page.evaluate(() => {
      const appearance = JSON.parse(localStorage.getItem('mxu-webui-appearance'));
      return {
        theme: appearance.theme,
        language: appearance.language,
        accent: appearance.accentColor,
      };
    }),
    { theme: 'dark', language: 'zh-CN', accent: 'deepsea' },
  );
  assert.equal(
    await page.evaluate(() => JSON.parse(localStorage.getItem('mxu-webui-appearance')).skinId),
    'naiwa',
  );
  checks.push('WebUI selection persists across reload without overwriting the backend appearance');

  const setTaskState = async (mode) =>
    page.evaluate(async (state) => {
      const { useAppStore } = await import('/src/stores/appStore.ts');
      const store = useAppStore.getState();
      store.updateInstance(store.activeInstanceId, { isRunning: state === 'running' });
      store.setInstanceTaskStatus(
        store.activeInstanceId,
        state === 'success'
          ? 'Succeeded'
          : state === 'error'
            ? 'Failed'
            : state === 'running'
              ? 'Running'
              : null,
      );
    }, mode);
  await setTaskState('running');
  await settings.click();
  const retained = await page.evaluate(async () => {
    const { useAppStore } = await import('/src/stores/appStore.ts');
    const before = useAppStore.getState();
    const instances = before.instances,
      statuses = before.instanceTaskStatus;
    before.setSkinId('deepseek');
    const after = useAppStore.getState();
    return (
      instances === after.instances &&
      statuses === after.instanceTaskStatus &&
      before.theme === after.theme &&
      before.accentColor === after.accentColor
    );
  });
  assert(retained);

  assert.equal(await preview.getAttribute('data-task-state'), 'idle');
  await page.getByRole('button', { name: '默认', exact: true }).click();
  assert.equal(await preview.count(), 0);
  await chooseFrog.click();
  await toMain();
  for (const state of ['running', 'success', 'error', 'idle']) {
    await setTaskState(state);
    assert.equal(await companion.getAttribute('data-task-state'), state);
    if (state === 'success') await clipPlaying('[data-skin-slot="companion"]');
    else assert(await companion.locator('video').evaluate((clip) => clip.paused));
    assert.equal(await companion.isDisabled(), state === 'error' || state === 'success');
  }
  checks.push('the live companion follows host results while the settings preview stays idle');
  await page
    .getByText('如需更稳定的体验，建议使用桌面客户端', { exact: false })
    .locator('..')
    .getByRole('button', { name: '关闭', exact: true })
    .click();
  // Populate the real TaskItem, tabs and log components, rather than screenshotting an empty shell.
  await page.evaluate(async () => {
    const { useAppStore } = await import('/src/stores/appStore.ts');
    const store = useAppStore.getState();
    const instanceId = store.activeInstanceId;
    store.renameInstance(instanceId, '日常任务');
    store.clearLogs(instanceId);
    store.setShowAddTaskPanel(false);
    store.updateInstance(instanceId, {
      selectedTasks: store.projectInterface.task.map((task, index) => ({
        id: `skin-fixture-task-${index}`,
        taskName: task.name,
        enabled: index !== 3,
        expanded: false,
        optionValues: {},
      })),
    });
    store.addLog(instanceId, { type: 'info', message: '配置已加载，等待开始任务。' });
    store.addLog(instanceId, { type: 'success', message: '日常任务列表已就绪。' });
    store.addLog(instanceId, { type: 'info', message: '任务将在当前配置中按顺序执行。' });
    const secondId = store.createInstance('活动安排', true);
    store.setActiveInstance(instanceId);
    store.updateInstance(secondId, { selectedTasks: [] });
    store.setShowAddTaskPanel(false);
  });
  await page.locator('[data-skin-slot="task-item"]').first().waitFor();
  assert.equal(await page.locator('[data-skin-slot="task-item"]').count(), sampleTasks.length);
  checks.push('visual fixtures render real task cards, multiple tabs and logs');

  const setAppearance = async (skinId, theme) => {
    await page.evaluate(
      async ({ id, mode }) => {
        const { useAppStore } = await import('/src/stores/appStore.ts');
        const store = useAppStore.getState();
        if (mode) store.setTheme(mode);
        store.setSkinId(id);
      },
      { id: skinId, mode: theme },
    );
    await page.waitForFunction((id) => document.body.dataset.mxuSkin === id, skinId);
  };
  const bodyTokens = () =>
    page.locator('body').evaluate((element) => {
      const style = getComputedStyle(element);
      return Object.fromEntries(
        [
          '--color-bg-primary',
          '--color-bg-secondary',
          '--color-text-primary',
          '--color-border',
          '--color-accent',
        ].map((name) => [name, style.getPropertyValue(name).trim()]),
      );
    });

  const layout = async () =>
    page.evaluate(async () => {
      const scroll = document.querySelector('[data-skin-slot="mobile-scroll"]');
      if (scroll) scroll.scrollTop = 0;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const selectors = [
        'tabs',
        'tab',
        'tabs-tools',
        'workspace',
        'task-panel',
        'task-list',
        'task-item',
        'toolbar',
        'start-button',
        'sidebar',
        'connection',
        'screenshot',
        'logs',
      ];
      return Object.fromEntries(
        selectors.flatMap((name) => {
          const element = document.querySelector(`[data-skin-slot="${name}"]`);
          if (!element) return [];
          const { left, top, right, bottom } = element.getBoundingClientRect();
          return [[name, { left, top, right, bottom }]];
        }),
      );
    });
  const assertTextContrast = async (locator, surface) => {
    const { ratio, context } = await locator.evaluate(async (el, selector) => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const luminance = (rgb) => {
        const [r, g, b] = rgb.match(/[\d.]+/g).map((value) => {
          const s = Number(value) / 255;
          return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const a = luminance(getComputedStyle(el).color);
      const b = luminance(getComputedStyle(selector ? el.closest(selector) : el).backgroundColor);
      return {
        ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
        context: [
          document.body.dataset.mxuSkin,
          document.documentElement.className,
          getComputedStyle(el).color,
          getComputedStyle(selector ? el.closest(selector) : el).backgroundColor,
          getComputedStyle(el).getPropertyValue('--color-accent'),
        ].join(' '),
      };
    }, surface);
    assert(ratio >= 4.5, `${locator} text contrast ${ratio.toFixed(2)}:1 ${context}`);
  };
  const assertSameLayout = (standard, actual, context, skinId) => {
    assert.deepEqual(Object.keys(actual), Object.keys(standard), context);
    for (const [name, box] of Object.entries(standard)) {
      if (skinId === 'gugugaga' && name === 'start-button') {
        // The penguin gets the trailing space in a wide toolbar.
        const action = actual[name];
        assert(action.left >= actual.toolbar.left && action.right <= actual.toolbar.right, context);
        continue;
      }
      for (const edge of ['left', 'top', 'right', 'bottom']) {
        const difference = Math.abs(actual[name][edge] - box[edge]);
        // Allow one host panel gutter for the stickers' borders and insets.
        assert(difference <= 16, `${context}: ${name}.${edge} moved ${difference}px from default`);
      }
    }
  };
  await page.setViewportSize({ width: 1280, height: 900 });
  for (const theme of ['light', 'dark']) {
    await setAppearance('default', theme);
    const standard = await bodyTokens();
    const standardLayout = await layout();
    assert(standardLayout['task-panel'] && standardLayout.sidebar);
    const palettes = [];
    for (const skinId of skins) {
      await setAppearance(skinId, theme);
      const palette = await bodyTokens();
      palettes.push(palette['--color-bg-primary']);
      assert.notEqual(palette['--color-bg-primary'], standard['--color-bg-primary']);
      assert.notEqual(palette['--color-border'], standard['--color-border']);
      assert.equal(palette['--color-accent'], standard['--color-accent']);
      assertSameLayout(standardLayout, await layout(), `${skinId} ${theme}`);
      const decor = page.locator('.skin-decor--tasks, .skin-decor--screenshot, .skin-decor--logs');
      assert.equal(await decor.count(), 3);
      assert(
        await decor.evaluateAll((elements) =>
          elements.every(
            (element) =>
              element.getAttribute('aria-hidden') === 'true' &&
              getComputedStyle(element).pointerEvents === 'none',
          ),
        ),
      );
      const sticker = page.locator('.skin-decor--tasks');
      const lastTask = await slot('task-item').last().boundingBox();
      const blankArea = await sticker.boundingBox();
      assert(
        blankArea && lastTask && blankArea.y >= lastTask.y + lastTask.height - 1,
        'the workspace illustration only occupies space below the task list',
      );
      assert(
        await sticker.locator('img, image').evaluateAll(async (images) => {
          if (!images.length) return false;
          const decoded = await Promise.all(
            images.map(async (element) => {
              const image = new Image();
              image.src = element instanceof SVGImageElement ? element.href.baseVal : element.src;
              await image.decode();
              return image.naturalWidth;
            }),
          );
          return decoded.every((width) => width > 0);
        }),
        'the bundled character must decode',
      );
      await slot('task-item').first().click({ button: 'right' });
      const menu = page.locator('body > div[class*="min-w-[180px]"]');
      await menu.waitFor();
      assert.equal(
        await menu.evaluate((element) =>
          getComputedStyle(element).getPropertyValue('--color-bg-secondary').trim(),
        ),
        palette['--color-bg-secondary'],
      );
      await slot('tabs-project').click();
      await menu.waitFor({ state: 'detached' });
      await takeScreenshot(`workspace-${skinId}-${theme}.png`);
    }
    assert.notEqual(palettes[0], palettes[1]);
    await setAppearance('default', theme);
    assert.deepEqual(await bodyTokens(), standard);
    assert.equal(await companion.count(), 0);
    assert.equal(
      await page.locator('.skin-decor--tasks, .skin-decor--screenshot, .skin-decor--logs').count(),
      0,
    );
  }
  checks.push(
    'both palettes reach body portals, preserve the host accent and retain the default controls in light and dark',
  );

  // Skin switching also retains focus and the component instance holding the captured frame.
  await slot('task-item').first().getByRole('checkbox').first().focus();
  const handle = await slot('screenshot').elementHandle();
  for (const skinId of [...characterSkins, 'default']) {
    await setAppearance(skinId, 'dark');
    if (skinId === 'gugugaga' || skinId === 'default') {
      assert.equal(await companion.count(), 0);
      assert.equal(await page.locator('.skin-decor--tasks').count(), 0);
    }
    assert(
      await handle.evaluate(
        (element) => element === document.querySelector('[data-skin-slot="screenshot"]'),
      ),
    );
    assert(
      await slot('task-item')
        .first()
        .evaluate((element) => element.contains(document.activeElement)),
    );
  }
  await handle.dispose();
  checks.push(
    'changing skins and returning to default retain native control focus and the screenshot panel',
  );

  const originalInstance = await page.evaluate(async () => {
    const { useAppStore } = await import('/src/stores/appStore.ts');
    const store = useAppStore.getState();
    const instance = store.getActiveInstance();
    const snapshot = { tasks: instance.selectedTasks, project: store.projectInterface };
    useAppStore.setState({
      projectInterface: {
        ...store.projectInterface,
        pretask: [{ name: 'windows-only', exec: 'fixture', controller: ['Windows'] }],
      },
    });
    store.updateInstance(instance.id, {
      selectedTasks: [
        { ...instance.selectedTasks[0], enabled: false, runOnce: true },
        {
          ...instance.selectedTasks[1],
          id: 'hidden',
          taskName: '__MXU_PRETASK__windows-only',
          enabled: true,
          expanded: true,
        },
        {
          ...instance.selectedTasks[2],
          id: 'removed',
          taskName: 'removed-from-project',
          enabled: true,
        },
      ],
    });
    return snapshot;
  });
  await page.getByText('已选 1 / 1', { exact: true }).waitFor();
  assert.equal(await slot('task-item').count(), 1);
  await slot('toolbar').getByTitle('全部展开', { exact: true }).waitFor();
  await page.evaluate(async (snapshot) => {
    const { useAppStore } = await import('/src/stores/appStore.ts');
    const store = useAppStore.getState();
    const id = store.activeInstanceId;
    store.collapseAllTasks(id, false);
    store.selectAllTasks(id, false);
    const hidden = useAppStore
      .getState()
      .getActiveInstance()
      .selectedTasks.find((task) => task.id === 'hidden');
    if (!hidden.enabled || !hidden.expanded) throw new Error('bulk actions changed hidden pretask');
    useAppStore.setState({ projectInterface: snapshot.project });
    store.updateInstance(id, { selectedTasks: snapshot.tasks });
  }, originalInstance);
  const dashboardButton = slot('tabs-tools').getByTitle('中控台视图');
  await dashboardButton.click();
  assert.equal(await slot('tab').locator('[aria-current="page"]').count(), 0);
  assert.equal(await page.locator('[data-skin-slot="tab"].text-accent').count(), 0);
  await dashboardButton.click();
  await slot('tab').locator('[aria-current="page"]').waitFor();
  checks.push(
    'queue counts, bulk actions and dashboard navigation agree with visible and active controls',
  );

  for (const skinId of skins) {
    await setAppearance(skinId, 'light');
    const logHeader = slot('logs').locator('button[aria-controls="inspector-device-panels"]');
    const devicePanels = page.locator('#inspector-device-panels');
    await logHeader.scrollIntoViewIfNeeded();
    const before = await devicePanels.boundingBox();
    await logHeader.locator('.lucide-chevron-down').click();
    await page.waitForFunction(
      () => document.getElementById('inspector-device-panels').getBoundingClientRect().height < 1,
    );
    assert.equal(await logHeader.getAttribute('aria-expanded'), 'false');
    await logHeader.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(
      (height) =>
        Math.abs(
          document.getElementById('inspector-device-panels').getBoundingClientRect().height -
            height,
        ) <= 1,
      before.height,
    );
    assert.equal(await logHeader.getAttribute('aria-expanded'), 'true');
  }
  checks.push(
    'the log header collapses and restores connection and screenshot panels in both skins',
  );

  await page.emulateMedia({ reducedMotion: 'reduce' });
  const start = slot('start-button');
  const log = page.locator('[data-log-type="success"]').first();
  for (const skinId of ['default', ...characterSkins]) {
    for (const theme of ['light', 'dark']) {
      await setAppearance(skinId, theme);
      for (const accent of ['pearl', 'deepsea', 'emerald']) {
        await page.mouse.move(5, 5);
        await page.evaluate(
          async (name) =>
            (await import('/src/stores/appStore.ts')).useAppStore.getState().setAccentColor(name),
          accent,
        );
        await assertTextContrast(log, '[data-skin-slot="log-scroll"]');
        await assertTextContrast(start);
        await start.hover();
        await assertTextContrast(start);
      }
    }
  }
  await page.mouse.move(5, 5);
  await page.evaluate(async () =>
    (await import('/src/stores/appStore.ts')).useAppStore.getState().setAccentColor('deepsea'),
  );
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  checks.push(
    'light, dark and green accent fills and log text meet 4.5:1 in every skin and appearance',
  );

  // An empty task list centers its import actions even when a pre-action appears above it.
  await slot('tab').filter({ hasText: '活动安排' }).click();
  const importButton = slot('empty-tasks').getByRole('button', {
    name: '从剪贴板导入配置',
    exact: true,
  });
  for (const preAction of [false, true]) {
    if (preAction) {
      await page.evaluate(async () => {
        const store = (await import('/src/stores/appStore.ts')).useAppStore.getState();
        store.addPreAction(store.activeInstanceId, {
          id: 'before-tasks',
          enabled: false,
          customName: '前置程序',
          program: '',
          args: '',
          waitForExit: true,
          skipIfRunning: true,
          useCmd: false,
        });
      });
      await slot('task-stack').getByText('前置程序', { exact: true }).waitFor();
    }
    await setAppearance('default', 'light');
    await importButton.waitFor();
    const normal = await importButton.boundingBox();
    for (const skinId of skins) {
      await setAppearance(skinId, 'light');
      await importButton.click({ trial: true });
      const decorated = await importButton.boundingBox();
      assert(
        Math.abs(decorated.x - normal.x) <= 16 && Math.abs(decorated.y - normal.y) <= 16,
        `${skinId}: empty import control moved with preAction=${preAction}`,
      );
    }
  }
  await slot('tab').filter({ hasText: '日常任务' }).click();
  checks.push('empty and pre-action-only lists keep the import control centered and clickable');

  await setAppearance('gugugaga', 'light');
  const emptyLogs = slot('empty-logs');
  assert.equal(await emptyLogs.count(), 0, 'populated logs have no sitting penguin');
  await slot('tab').filter({ hasText: '活动安排' }).click();
  await emptyLogs.waitFor();
  assert.match(
    await emptyLogs.evaluate((el) => getComputedStyle(el, '::after').backgroundImage),
    /gugugaga-sit/,
  );
  await slot('logs').getByRole('tab', { name: '历史记录' }).click();
  await emptyLogs.waitFor({ state: 'detached' });
  await slot('logs').getByRole('tab', { name: '运行日志' }).click();
  await slot('tab').filter({ hasText: '日常任务' }).click();
  checks.push(
    'the penguin decorates only empty live logs and leaves history and log entries clear',
  );

  // Feed an image through the WebUI screenshot API and verify empty-state art goes away.
  const setConnected = (connected) =>
    page.evaluate(async (value) => {
      const store = (await import('/src/stores/appStore.ts')).useAppStore.getState();
      store.setInstanceConnectionStatus(
        store.activeInstanceId,
        value ? 'Connected' : 'Disconnected',
      );
    }, connected);
  await setAppearance('deepseek', 'light');
  await setConnected(true);
  const frame = slot('screenshot-screen').getByAltText('Screenshot', { exact: true });
  await frame.waitFor();
  for (const skinId of skins) {
    await setAppearance(skinId, 'light');
    assert.equal(await page.locator('.skin-decor--screenshot').count(), 0);
    assert(
      await frame.evaluate(async (image) => {
        await image.decode();
        return image.naturalWidth > 0;
      }),
    );
  }
  await setConnected(false);
  await page.locator('.skin-decor--screenshot').waitFor();
  checks.push(
    'a frame from the WebUI screenshot endpoint replaces the empty-state artwork on both skins',
  );

  // Drag between actual tab centers on both navigation axes.
  await setAppearance('deepseek', 'light');
  const instanceOrder = await page.evaluate(async () =>
    (await import('/src/stores/appStore.ts')).useAppStore
      .getState()
      .instances.map((instance) => instance.id),
  );
  const activeBeforeReorder = await page.evaluate(
    async () => (await import('/src/stores/appStore.ts')).useAppStore.getState().activeInstanceId,
  );
  const tabs = page.locator('[data-skin-slot="tab"]');
  for (const [width, orientation] of [
    [1000, 'horizontal'],
    [1280, 'vertical'],
  ]) {
    await page.setViewportSize({ width, height: 900 });
    await page.locator(`[data-skin-slot="tabs"][data-orientation="${orientation}"]`).waitFor();
    const drag = await tabs.first().locator('.drag-handle').boundingBox();
    const targetTab = await tabs.nth(1).boundingBox();
    assert(drag && targetTab);
    await page.mouse.move(drag.x + drag.width / 2, drag.y + drag.height / 2);
    await page.mouse.down();
    await page.mouse.move(targetTab.x + targetTab.width / 2, targetTab.y + targetTab.height / 2, {
      steps: 8,
    });
    await page.mouse.up();
    const reorderedIds = [instanceOrder[1], instanceOrder[0], ...instanceOrder.slice(2)];
    await page.waitForFunction(async (expected) => {
      const { useAppStore } = await import('/src/stores/appStore.ts');
      return (
        JSON.stringify(useAppStore.getState().instances.map((instance) => instance.id)) ===
        JSON.stringify(expected)
      );
    }, reorderedIds);
    await page.evaluate(
      async ({ id }) => {
        const { useAppStore } = await import('/src/stores/appStore.ts');
        useAppStore.getState().reorderInstances(1, 0);
        useAppStore.getState().setActiveInstance(id);
      },
      { id: activeBeforeReorder },
    );
  }
  checks.push(
    'horizontal and vertical navigation reorder instances using their actual hit regions',
  );

  // Native task controls keep operating in both decorated layouts.
  for (const skinId of skins) {
    await setAppearance(skinId, 'light');
    await setTaskState('idle');
    const firstTask = page.locator('[data-skin-slot="task-item"]').first();
    await firstTask.getByTitle('单击选中/取消', { exact: true }).click();
    assert.equal(
      await page.evaluate(
        async () =>
          (await import('/src/stores/appStore.ts')).useAppStore.getState().getActiveInstance()
            .selectedTasks[0].enabled,
      ),
      false,
    );
    await firstTask.getByTitle('单击选中/取消', { exact: true }).click();
    await firstTask.getByTitle('展开选项', { exact: true }).click();
    assert.equal(await firstTask.getAttribute('data-expanded'), 'true');
    await firstTask.getByTitle('折叠选项', { exact: true }).click();
    assert.equal(await firstTask.getAttribute('data-expanded'), 'false');
    const beforeMove = await page.evaluate(async () =>
      (await import('/src/stores/appStore.ts')).useAppStore
        .getState()
        .getActiveInstance()
        .selectedTasks.map((task) => task.id),
    );
    await firstTask.click({ button: 'right' });
    await page.getByRole('button', { name: '下移', exact: true }).click();
    assert.deepEqual(
      await page.evaluate(async () =>
        (await import('/src/stores/appStore.ts')).useAppStore
          .getState()
          .getActiveInstance()
          .selectedTasks.map((task) => task.id),
      ),
      [beforeMove[1], beforeMove[0], ...beforeMove.slice(2)],
    );
    await page.locator('[data-skin-slot="task-item"]').nth(1).click({ button: 'right' });
    await page.getByRole('button', { name: '上移', exact: true }).click();
    assert.deepEqual(
      await page.evaluate(async () =>
        (await import('/src/stores/appStore.ts')).useAppStore
          .getState()
          .getActiveInstance()
          .selectedTasks.map((task) => task.id),
      ),
      beforeMove,
    );
  }
  checks.push('both skins retain task enable, option expansion and context-menu reordering');

  // Reorder adjacent tasks with the native pointer and keyboard handles.
  await page.setViewportSize({ width: 1280, height: 900 });
  await setAppearance('naiwa', 'light');
  await setTaskState('idle');
  const beforePointerDrag = await page.evaluate(async () =>
    (await import('/src/stores/appStore.ts')).useAppStore
      .getState()
      .getActiveInstance()
      .selectedTasks.map((task) => task.id),
  );
  const taskRows = page.locator('[data-skin-slot="task-item"]');
  const dragHandle = await taskRows
    .first()
    .locator('[aria-roledescription="sortable"]')
    .boundingBox();
  const nextTaskHeader = await taskRows
    .nth(1)
    .locator('[data-skin-slot="task-item-head"]')
    .boundingBox();
  assert(dragHandle && nextTaskHeader, 'native sortable handles and the next task must be visible');
  await page.mouse.move(dragHandle.x + dragHandle.width / 2, dragHandle.y + dragHandle.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    nextTaskHeader.x + nextTaskHeader.width / 2,
    nextTaskHeader.y + nextTaskHeader.height / 2,
    {
      steps: 12,
    },
  );
  await page.mouse.up();
  const afterPointerDrag = [
    beforePointerDrag[1],
    beforePointerDrag[0],
    ...beforePointerDrag.slice(2),
  ];
  await page.waitForFunction(async (expected) => {
    const { useAppStore } = await import('/src/stores/appStore.ts');
    return (
      JSON.stringify(
        useAppStore
          .getState()
          .getActiveInstance()
          .selectedTasks.map((task) => task.id),
      ) === JSON.stringify(expected)
    );
  }, afterPointerDrag);
  await page.evaluate(async () => {
    const { useAppStore } = await import('/src/stores/appStore.ts');
    const store = useAppStore.getState();
    store.reorderTasks(store.activeInstanceId, 1, 0);
  });
  assert.deepEqual(
    await page.evaluate(async () =>
      (await import('/src/stores/appStore.ts')).useAppStore
        .getState()
        .getActiveInstance()
        .selectedTasks.map((task) => task.id),
    ),
    beforePointerDrag,
  );
  checks.push(
    'native pointer drag from the first task to the second swaps adjacent tasks without skipping an entry',
  );

  // PointerSensor consumes all clicks (including keyboard-generated ones) for 50 ms after drop.
  await page.waitForTimeout(55);
  const keyboardHandle = page
    .locator('[data-skin-slot="task-item"]')
    .first()
    .locator('[aria-roledescription="sortable"]');
  await keyboardHandle.focus();
  await page.keyboard.press('Space');
  // KeyboardSensor attaches the document key listener on the next turn.
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  await page.waitForFunction(async (expected) => {
    const { useAppStore } = await import('/src/stores/appStore.ts');
    return (
      JSON.stringify(
        useAppStore
          .getState()
          .getActiveInstance()
          .selectedTasks.map((task) => task.id),
      ) === JSON.stringify(expected)
    );
  }, afterPointerDrag);
  await page.evaluate(async () => {
    const { useAppStore } = await import('/src/stores/appStore.ts');
    const store = useAppStore.getState();
    store.reorderTasks(store.activeInstanceId, 1, 0);
  });
  checks.push('keyboard Space/ArrowDown/Space moves the adjacent task');

  // Controlled backend cache fixture: these are host facts, never inferred from decoration.
  await page.evaluate(async () => {
    const { useAppStore } = await import('/src/stores/appStore.ts');
    const store = useAppStore.getState();
    const instance = store.getActiveInstance();
    useAppStore.setState({
      instanceTaskRunStatus: {
        ...store.instanceTaskRunStatus,
        [instance.id]: {
          [instance.selectedTasks[0].id]: 'succeeded',
          [instance.selectedTasks[1].id]: 'running',
        },
      },
    });
  });
  // dnd-kit restores keyboard focus on the frame after a drop.
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  const statusRow = slot('task-item').first();
  const statusMark = statusRow.locator('.task-status-mark');
  const rowDisclosure = statusRow.locator('button[aria-controls]');
  const wasExpanded = await rowDisclosure.getAttribute('aria-expanded');
  const markerBefore = await statusMark.boundingBox();
  await rowDisclosure.press('Enter');
  await page.waitForFunction(
    (previous) =>
      document
        .querySelector('[data-skin-slot="task-item"] button[aria-controls]')
        ?.getAttribute('aria-expanded') === String(previous !== 'true'),
    wasExpanded,
    { timeout: 3000 },
  );
  const statusHead = await statusRow.locator('[data-skin-slot="task-item-head"]').boundingBox();
  const markerAfter = await statusMark.boundingBox();
  assert.equal(markerAfter.height, markerBefore.height);
  assert(
    markerAfter.y >= statusHead.y &&
      markerAfter.y + markerAfter.height <= statusHead.y + statusHead.height,
  );
  await rowDisclosure.press('Enter');
  checks.push('a task status mark stays alongside its title across disclosure states');

  const taskFacts = await page.evaluate(async () =>
    JSON.stringify(
      (await import('/src/stores/appStore.ts')).useAppStore.getState().instanceTaskRunStatus,
    ),
  );

  const decorationAnimations = () =>
    page.evaluate(() =>
      [
        ...document.querySelectorAll(
          '[data-skin-ambient], .skin-decor--tasks, .skin-decor--screenshot, .skin-decor--logs, [data-builtin-skin]',
        ),
      ]
        .flatMap((element) => element.getAnimations({ subtree: true }))
        .filter((animation) => animation.playState === 'running')
        .map((animation) => animation.animationName),
    );
  const assertStopped = async () => {
    // Let the Web Animations timeline commit the reduced-duration CSS transitions.
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    assert.deepEqual(await decorationAnimations(), []);
    assert(
      await companion.locator('video').evaluateAll((clips) => clips.every((clip) => clip.paused)),
    );
  };
  const assertTaskFacts = async () => {
    assert.equal(await slot('task-item').nth(0).getAttribute('data-task-status'), 'succeeded');
    assert.equal(await slot('task-item').nth(1).getAttribute('data-task-status'), 'running');
    assert.equal(
      await page.evaluate(async () =>
        JSON.stringify(
          (await import('/src/stores/appStore.ts')).useAppStore.getState().instanceTaskRunStatus,
        ),
      ),
      taskFacts,
    );
  };
  await setTaskState('running');
  // App legitimately refreshes host runtime facts on foreground recovery. Return the
  // same controlled backend facts through the real snake_case HTTP contract, rather
  // than erasing them with the startup-only empty /maa/state response.
  backendTaskInstances = await page.evaluate(async () => {
    const { useAppStore } = await import('/src/stores/appStore.ts');
    const store = useAppStore.getState();
    const instance = store.getActiveInstance();
    return {
      [instance.id]: {
        connected: store.instanceConnectionStatus[instance.id] === 'Connected',
        resource_loaded: !!store.instanceResourceLoaded[instance.id],
        tasker_inited: false,
        is_running: instance.isRunning,
        task_run_state: {
          statuses: store.instanceTaskRunStatus[instance.id],
          mappings: store.maaTaskIdMapping[instance.id] ?? {},
          pending_task_ids: store.instancePendingTaskIds[instance.id] ?? [],
          current_task_index: store.instanceCurrentTaskIndex[instance.id] ?? 0,
          overall_status: store.instanceTaskStatus[instance.id] ?? null,
        },
      },
    };
  });

  for (const skinId of skins) {
    await setAppearance(skinId, 'dark');
    await waitForMotion('full');
    await companion.click({ trial: true });
    await companion.press('Enter');
    await page.locator('[data-skin-slot="companion"][data-interacting="true"]').waitFor();
    await clipPlaying('[data-skin-slot="companion"]');
    await assertTaskFacts();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await waitForMotion('reduced');
    await assertStopped();
    await assertTaskFacts();
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await waitForMotion('full');
    await settings.click();
    await reducedMotion.check();
    await toMain();
    await waitForMotion('reduced');
    await assertStopped();
    await assertTaskFacts();
    await settings.click();
    await reducedMotion.uncheck();
    await toMain();
    await waitForMotion('full');

    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'hidden',
      });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForFunction(() => document.body.dataset.skinMotion === 'paused');
    await assertStopped();
    await assertTaskFacts();
    await page.evaluate(() => {
      delete document.hidden;
      delete document.visibilityState;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForFunction(() => document.body.dataset.skinMotion === 'full');
    await assertTaskFacts();
  }
  backendTaskInstances = {};
  await page.evaluate(async () => {
    const { useAppStore } = await import('/src/stores/appStore.ts');
    const store = useAppStore.getState();
    const statuses = { ...store.instanceTaskRunStatus };
    delete statuses[store.activeInstanceId];
    useAppStore.setState({ instanceTaskRunStatus: statuses });
  });

  await setTaskState('idle');
  checks.push(
    'interactions, OS/app motion reduction and backgrounding preserve the host task statuses and pause decoration',
  );

  const assertHitTarget = async (control, context) => {
    await control.scrollIntoViewIfNeeded();
    assert(
      await control.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const target = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
        );
        return element.contains(target);
      }),
      context,
    );
    await control.focus();
    assert(await control.evaluate((element) => document.activeElement === element), context);
  };
  for (const [width, height] of [
    [1280, 900],
    [1200, 900],
    [1199, 900],
    [850, 525],
    [800, 900],
    [775, 900],
    [768, 900],
    [680, 420],
    [566, 350],
    [390, 844],
    [320, 640],
  ]) {
    await page.setViewportSize({ width, height });
    await setAppearance('default', 'dark');
    const normal = await layout();
    for (const skinId of characterSkins) {
      await setAppearance(skinId, 'dark');
      const actual = await layout();
      const orientation = width >= 1200 ? 'vertical' : 'horizontal';
      assert.equal(await slot('tabs').getAttribute('data-orientation'), orientation);
      assertSameLayout(normal, actual, `${skinId} ${width}x${height}`, skinId);
      if (skinId === 'gugugaga' && (width === 1280 || width === 850)) {
        const stickerVisible = await slot('start-button').evaluate(
          (el) => getComputedStyle(el, '::after').display !== 'none',
        );
        assert.equal(
          stickerVisible,
          width === 1280,
          'the penguin yields its place in a narrow toolbar',
        );
      }
      if (orientation === 'vertical') {
        assert(actual.tabs.right <= actual['task-panel'].left + 1);
        const newTab = await slot('tabs-new').boundingBox();
        assert(
          newTab.width >= actual.tab.right - actual.tab.left - 1,
          'rail action fits its label',
        );
      } else {
        assert(actual.tabs.bottom <= actual.workspace.top + 1);
      }
      const inspector = await page.evaluate(() => {
        const element = (name) => document.querySelector(`[data-skin-slot="${name}"]`);
        const rect = (el) => el.getBoundingClientRect();
        const chevrons = ['connection', 'screenshot', 'logs'].flatMap((name) => {
          const icon = element(name).querySelector('.inspector-disclosure svg');
          return icon ? [rect(icon).left + rect(icon).width / 2] : [];
        });
        return {
          offset: Math.max(...chevrons) - Math.min(...chevrons),
          logBorder: getComputedStyle(element('logs')).borderBottomWidth,
          dangling: [...document.querySelectorAll('[aria-controls]')]
            .filter(
              (el) =>
                el.checkVisibility() && !document.getElementById(el.getAttribute('aria-controls')),
            )
            .map((el) => el.getAttribute('aria-controls')),
        };
      });
      assert(
        inspector.offset <= 1,
        `${skinId} ${width}: inspector disclosure columns separated by ${inspector.offset}px`,
      );
      assert.notEqual(inspector.logBorder, '0px');
      assert.deepEqual(inspector.dangling, []);
      if (width >= 768) {
        assert(actual.sidebar.right <= width + 1, `${skinId} ${width}: sidebar clips`);
      }
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      assert.equal(await slot('mobile-scroll').count(), width < 768 ? 1 : 0);
      for (const control of [
        slot('start-button'),
        ...(skinId === 'gugugaga' ? [] : [companion]),
        slot('screenshot').getByRole('button', { name: '实时截图', exact: true }),
        slot('connection').getByRole('button', { name: '连接设置', exact: true }),
        page.locator('#add-task-button'),
      ]) {
        await assertHitTarget(control, `${skinId} ${width}x${height}: blocked control`);
      }
      await page.locator('#add-task-button').click();
      const addPanelOpen = () =>
        page.evaluate(
          async () =>
            (await import('/src/stores/appStore.ts')).useAppStore.getState().showAddTaskPanel,
        );
      assert(await addPanelOpen());
      await page.locator('#add-task-button').click();
      assert.equal(await addPanelOpen(), false);
      await page.waitForFunction(
        () => document.getElementById('add-task-panel').getBoundingClientRect().height < 1,
      );
      if (output && width === 390) {
        await slot('connection').scrollIntoViewIfNeeded();
        await takeScreenshot(`main-${skinId}-mobile.png`);
      }
    }
    checks.push(
      `native controls and slots match the default layout and accept input at ${width}x${height}`,
    );
  }
  // Native anchored popovers must fit both desktop and mobile tab bars.
  await page.setViewportSize({ width: 850, height: 525 });
  const priorPopoverState = await page.evaluate(async () => {
    const { useAppStore } = await import('/src/stores/appStore.ts');
    const store = useAppStore.getState();
    const previous = {
      updateInfo: store.updateInfo,
      recentlyClosed: store.recentlyClosed,
      showUpdateDialog: store.showUpdateDialog,
    };
    useAppStore.setState({
      recentlyClosed: [
        { id: 'skin-closed-fixture', name: '已关闭的示例', closedAt: Date.now(), tasks: [] },
      ],
    });
    store.setUpdateInfo({
      hasUpdate: true,
      versionName: '0.0.1-preview',
      releaseNote: '受控界面预览，无可下载文件。',
    });
    return previous;
  });
  // The host announces an update automatically. Close that first announcement,
  // then open each popup through its real button below without downloading anything.
  const updatePopover = page.locator('[data-skin-slot="update-popover"]');
  await updatePopover.waitFor();
  await page.mouse.click(2, 2);
  await updatePopover.waitFor({ state: 'detached' });
  for (const [width, height] of [
    [1280, 900],
    [850, 525],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    for (const skinId of characterSkins) {
      await setAppearance(skinId, 'light');
      for (const [title, slot] of [
        ['发现新版本', 'update-popover'],
        ['最近关闭', 'recently-closed-popover'],
      ]) {
        const popup = page.locator(`[data-skin-slot="${slot}"]`);
        await page.getByTitle(title, { exact: true }).click();
        await popup.waitFor();
        assert(
          await popup.evaluate((element) => {
            const box = element.getBoundingClientRect();
            return (
              box.width > 0 &&
              box.height > 0 &&
              box.left >= 0 &&
              box.top >= 0 &&
              box.right <= innerWidth + 1 &&
              box.bottom <= innerHeight + 1
            );
          }),
          `${skinId} ${width}x${height}: ${slot} must remain entirely inside the viewport`,
        );
        await page.mouse.click(2, 2);
        await popup.waitFor({ state: 'detached' });
      }
    }
  }
  await page.evaluate(async (previous) => {
    const { useAppStore } = await import('/src/stores/appStore.ts');
    useAppStore.setState(previous);
  }, priorPopoverState);
  checks.push(
    'native update and recently-closed popovers open, fit and dismiss from all character skins on wide, compact and mobile layouts without downloading or reopening',
  );

  for (const language of ['zh-CN', 'zh-TW', 'en-US', 'ja-JP', 'ko-KR']) {
    await page.evaluate(
      async (language) =>
        (await import('/src/stores/appStore.ts')).useAppStore.getState().setLanguage(language),
      language,
    );
    // A wide desktop can still have a narrow inspector. Test the panel, not the viewport.
    await page.setViewportSize({ width: 1280, height: 900 });
    for (const skinId of ['default', ...characterSkins]) {
      await setAppearance(skinId, 'light');
      for (const width of [240, 272, 288, 320, 360]) {
        await page.evaluate(async (value) => {
          (await import('/src/stores/appStore.ts')).useAppStore
            .getState()
            .setRightPanelWidth(value);
        }, width);
        const header = await slot('logs')
          .locator('.inspector-header')
          .evaluate((el) => {
            const rect = (selector) => el.querySelector(selector).getBoundingClientRect();
            const [first, second] = [...el.querySelectorAll('[role="tab"]')].map((tab) =>
              tab.getBoundingClientRect(),
            );
            const actions = rect('.inspector-actions');
            const decor = el.querySelector('.skin-decor--logs')?.getBoundingClientRect();
            return {
              sameRow: first.top === second.top && second.height <= 30,
              fits:
                second.right <= actions.left &&
                (!decor?.width || (decor.left >= second.right && decor.right <= actions.left)),
              width: el.closest('[data-skin-slot="sidebar"]').getBoundingClientRect().width,
            };
          });
        assert.deepEqual(
          header,
          { sameRow: true, fits: true, width },
          `${language} ${skinId} inspector ${width}`,
        );
      }
    }
    await page.evaluate(async () => {
      (await import('/src/stores/appStore.ts')).useAppStore.getState().setRightPanelWidth(320);
    });
    for (const [width, height] of [
      [768, 900],
      [390, 844],
    ]) {
      await page.setViewportSize({ width, height });
      for (const skinId of characterSkins) {
        await setAppearance(skinId, 'light');
        await page.evaluate(
          () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
        const action = page.locator('[data-role="start-stop-button"]').filter({ visible: true });
        await action.scrollIntoViewIfNeeded();
        assert(
          await action.evaluate((element) => {
            const box = element.getBoundingClientRect();
            return box.left >= 0 && box.right <= innerWidth + 1;
          }),
          `${skinId} ${language} ${width}: action clips`,
        );
        assert(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
          `${skinId} ${language} ${width}: horizontal overflow`,
        );
      }
    }
  }
  await page.evaluate(async () =>
    (await import('/src/stores/appStore.ts')).useAppStore.getState().setLanguage('zh-CN'),
  );
  checks.push(
    'log tabs and actions share one row in all five languages and four skins at inspector widths 240–360px',
    'all five languages keep task actions inside the viewport in all character skins at 768px and 390px',
  );
  await page.evaluate(async () => {
    const { useAppStore } = await import('/src/stores/appStore.ts');
    const store = useAppStore.getState();
    const instance = store.getActiveInstance();
    const task = instance.selectedTasks[0];
    const options = {
      toggle: {
        type: 'switch',
        label: '带子选项的开关',
        cases: [{ name: 'Yes', option: ['nested'] }, { name: 'No' }],
      },
      second: {
        type: 'switch',
        label: '记录结果',
        cases: [{ name: 'Yes', option: ['detail'] }, { name: 'No' }],
      },
      detail: { type: 'input', inputs: [{ name: 'message', default: 'ok' }] },
      nested: { type: 'input', inputs: [{ name: 'value', default: '1' }] },
      choose: {
        type: 'select',
        label: '选择任务资源',
        cases: [{ name: '每日' }, { name: '活动' }],
      },
      checks: { type: 'checkbox', cases: [{ name: '第一个选项' }, { name: '第二个选项' }] },
      text: { type: 'input', inputs: [{ name: 'long-input-name', default: 'sample' }] },
      hotkey: { type: 'hotkey', hotkeys: [{ name: 'key', default: 'F1' }] },
    };
    const pi = store.projectInterface;
    useAppStore.setState({
      projectInterface: {
        ...pi,
        option: options,
        task: pi.task.map((item) =>
          item.name === task.taskName
            ? { ...item, option: ['toggle', 'choose', 'checks', 'text', 'hotkey', 'second'] }
            : item,
        ),
      },
    });
    store.updateInstance(instance.id, {
      selectedTasks: [
        {
          ...task,
          expanded: true,
          collapsedOptions: { toggle: false, second: false },
          optionValues: {
            toggle: { type: 'switch', value: true },
            second: { type: 'switch', value: true },
          },
        },
      ],
    });
  });
  for (const width of [1340, 960, 390, 320]) {
    await page.setViewportSize({ width, height: 850 });
    const groups = page.locator('.task-options > [data-group-anchor]');
    await groups.first().waitFor();
    assert.equal(await groups.count(), 6);
    const bounds = await groups.evaluateAll((elements) =>
      elements.map((el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, overflow: el.scrollWidth - el.clientWidth };
      }),
    );
    assert(
      bounds.every(
        (box) =>
          box.left === bounds[0].left &&
          box.right === bounds[0].right &&
          box.overflow <= 1 &&
          box.right <= width,
      ),
      `option alignment at ${width}px: ${JSON.stringify(bounds)}`,
    );
    const toggle = page.locator('[data-option-key="toggle"] button[aria-expanded]').first();
    if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
    const nested = page.locator('[data-option-key="nested"]').first();
    await nested.waitFor();
    assert((await nested.boundingBox()).x > bounds[0].left, 'nested fields retain an indent');
  }
  checks.push(
    'switch, select, checkbox, input, hotkey and nested options align from 320px to 1340px',
  );
  await page.setViewportSize({ width: 1280, height: 465 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const jump = page.locator('.task-group-jump');
  const list = slot('task-list');
  const group = page.locator('[data-group-anchor="toggle"]');
  const remove = slot('task-item-head').getByTitle('移除任务');
  await page.mouse.move(5, 5);
  await remove.focus();
  assert.equal(await remove.evaluate((button) => getComputedStyle(button).opacity), '1');
  for (const skinId of ['default', ...characterSkins]) {
    for (const theme of ['light', 'dark']) {
      await setAppearance(skinId, theme);
      await list.evaluate((el) => {
        el.scrollTop = 0;
      });
      await jump.waitFor({ state: 'detached' });
      await group.evaluate((el) => {
        const list = el.closest('[data-skin-slot="task-list"]');
        const header = document.querySelector('[data-task-sticky]');
        list.scrollTop +=
          el.getBoundingClientRect().top -
          list.getBoundingClientRect().top -
          header.getBoundingClientRect().height +
          32;
      });
      await jump.waitFor({ timeout: 3000 });
      assert.match(await jump.getAttribute('aria-label'), /带子选项的开关/);
      await assertTextContrast(jump, '[data-task-sticky]');
      await jump.focus();
      await page.keyboard.press('Enter');
      assert(
        Math.abs(
          (await group.boundingBox()).y -
            (await slot('task-item-head').boundingBox()).y -
            (await slot('task-item-head').boundingBox()).height,
        ) < 3,
        'jump returns to the group without collapsing',
      );
    }
  }
  checks.push(
    'keyboard focus reveals row actions and the sticky jump follows only the current group',
  );
  assert.deepEqual(errors, [], 'no browser runtime errors');
  console.log(
    JSON.stringify(
      {
        checks,
        browser: browser.version(),
        boundary:
          'Actual React App and settings in Chromium with a simulated backend; no native Tauri or real devices.',
      },
      null,
      2,
    ),
  );
} finally {
  await browser?.close();
  await server.close();
}
