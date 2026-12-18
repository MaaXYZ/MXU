import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

test('PI UI ignores private fields while retaining standard options and Linux controllers', async () => {
  // Vite supplies the same module aliases and import.meta.env as the application.
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => null, setItem: () => {} },
  });
  const server = await createServer({
    server: { middlewareMode: true },
    optimizeDeps: { noDiscovery: true, include: [] },
    appType: 'custom',
  });
  try {
    const { useAppStore } = await server.ssrLoadModule('/src/stores/appStore.ts');
    const { OptionEditor, SwitchGrid } = await server.ssrLoadModule(
      '/src/components/OptionEditor.tsx',
    );
    const { isControllerType } = await server.ssrLoadModule('/src/types/interface.ts');
    const { buildLinuxControllerConfig } = await server.ssrLoadModule('/src/utils/controller.ts');
    const { generateTaskPipelineOverride } = await server.ssrLoadModule(
      '/src/utils/pipelineOverride.ts',
    );
    let inputIconReads = 0;
    const projectInterface = {
      interface_version: 2,
      name: 'test',
      resource: [],
      controller: [
        {
          name: 'linux',
          type: 'Linux',
          linux: { input: 'Wlr', screencap: 'Wlr', use_win32_vk_code: false },
        },
      ],
      task: [{ name: 'test', entry: 'Entry', option: ['Hotkey'] }],
      option: {
        Input: {
          type: 'input',
          label: '**Option**',
          inputs: [
            {
              name: 'plain',
              label: '<b>Input</b>',
              input_type: 'time',
              placeholder: 'PRIVATE',
              get icon() {
                inputIconReads += 1;
                return 'private.png';
              },
            },
            { name: 'secret', password: true },
            { name: 'folder', input_type: 'directory' },
          ],
        },
        Cases: {
          type: 'select',
          label: '**Select**',
          cases: [{ name: 'first', label: '![](icon.png) Case' }],
        },
        Hotkey: {
          type: 'hotkey',
          hotkeys: [{ name: 'key', default: 'A', input_type: 'file', placeholder: 'PRIVATE' }],
          pipeline_override: { Entry: { key: '{key}' } },
        },
        ProtectedPaths: {
          type: 'input',
          inputs: [
            { name: 'file', input_type: 'file', password: true },
            { name: 'directory', input_type: 'directory', password: true },
            { name: 'plainFile', input_type: 'file' },
            { name: 'plainDirectory', input_type: 'directory' },
          ],
        },
      },
    };
    // Zustand's server renderer reads the initial snapshot.
    Object.assign(useAppStore.getInitialState(), {
      projectInterface,
      language: 'en-US',
      instances: [],
      globalOptionValues: {
        ProtectedPaths: {
          type: 'input',
          values: {
            file: 'private-file',
            directory: 'private-directory',
            plainFile: 'public-file',
            plainDirectory: 'public-directory',
          },
        },
      },
    });
    const renderOption = (optionKey: string) =>
      renderToStaticMarkup(createElement(OptionEditor, { optionKey, globalScope: true }));
    const inputHtml = renderOption('Input');
    assert.match(inputHtml, /\*\*Option\*\*/);
    assert.match(inputHtml, /&lt;b&gt;Input&lt;\/b&gt;/);
    assert.doesNotMatch(inputHtml, /PRIVATE|type="time"|<b>/);
    // AsyncIcon renders null on the server; detect metadata reads before any effect runs.
    assert.equal(inputIconReads, 0, 'PI input icon metadata must not be read');
    assert.match(inputHtml, /type="password"/);
    const casesHtml = renderOption('Cases');
    assert.match(casesHtml, /!\[\]\(icon\.png\) Case/);
    assert.doesNotMatch(casesHtml, /<img/);
    assert.doesNotMatch(renderOption('Hotkey'), /PRIVATE/);
    const pathInputs = renderOption('ProtectedPaths').match(/<input\b[^>]*>/g) || [];
    assert.equal(pathInputs.length, 4);
    for (const value of ['private-file', 'private-directory']) {
      const input = pathInputs.find((html) => html.includes(`value="${value}"`));
      assert.ok(input, `Missing protected path input: ${value}`);
      assert.match(input, /type="password"/);
      assert.match(input, /autoComplete="off"/);
    }
    for (const value of ['public-file', 'public-directory']) {
      const input = pathInputs.find((html) => html.includes(`value="${value}"`));
      assert.ok(input, `Missing plain path input: ${value}`);
      assert.match(input, /type="text"/);
    }
    assert.match(renderOption('__MXU_WAITUNTIL_OPTION__'), /type="time"/);
    assert.match(renderOption('__MXU_LAUNCH_OPTION__'), /placeholder="[^\"]+"/);
    const gridHtml = renderToStaticMarkup(
      createElement(SwitchGrid, {
        instanceId: '',
        taskId: '',
        items: [{ optionKey: 'A', label: '**Grid**', isChecked: false }],
      }),
    );
    assert.match(gridHtml, /\*\*Grid\*\*/);
    for (const value of [
      'Adb',
      'IOS',
      'Win32',
      'MacOS',
      'Linux',
      'PlayCover',
      'Gamepad',
      'Custom',
    ]) {
      assert.equal(isControllerType(value), true);
    }
    for (const value of ['WlRoots', '', undefined]) assert.equal(isControllerType(value), false);
    const linuxConfig = buildLinuxControllerConfig(projectInterface.controller[0], {
      wlrSocketPath: '/run/user/test-wayland',
    });
    assert.equal(linuxConfig.type, 'Linux');
    assert.equal(linuxConfig.wlr_socket_path, '/run/user/test-wayland');
    const task = { id: 'test', taskName: 'test', enabled: true, expanded: true, optionValues: {} };
    assert.deepEqual(JSON.parse(generateTaskPipelineOverride(task, projectInterface, 'linux')), [
      { Entry: { key: 30 } },
    ]);
    projectInterface.controller[0].linux.use_win32_vk_code = true;
    assert.deepEqual(JSON.parse(generateTaskPipelineOverride(task, projectInterface, 'linux')), [
      { Entry: { key: 65 } },
    ]);
  } finally {
    await server.close();
  }
});

test('IOS passes the selected UDID and xdb options through controller creation', async () => {
  const { buildIosControllerConfig } = await import('../src/utils/iosController');
  const ios = {
    connection: 'WiFi' as const,
    screencap: 'ScreenshotService',
    config: { server_port: 19222, shared_control: false },
  };
  const actual = buildIosControllerConfig(
    { name: 'phone', type: 'IOS', ios, display_raw: true },
    'selected',
  );
  assert.deepEqual(JSON.parse(JSON.stringify(actual)), {
    type: 'IOS',
    udid: 'selected',
    ...ios,
    display_raw: true,
  });
  const defaults = buildIosControllerConfig({ name: 'tablet', type: 'IOS' }, 'usb-device');
  assert.deepEqual(JSON.parse(JSON.stringify(defaults)), {
    type: 'IOS',
    udid: 'usb-device',
    connection: 'Auto',
    config: {},
  });
});

test('PI loader keeps IOS and filters deprecated controllers on every host platform', async (t) => {
  const server = await createServer({
    server: { middlewareMode: true, hmr: false },
    optimizeDeps: { noDiscovery: true, include: [] },
    appType: 'custom',
  });
  try {
    const { autoLoadInterface } = await server.ssrLoadModule('/src/services/interfaceLoader.ts');
    const { loggers } = await server.ssrLoadModule('/src/utils/logger.ts');
    const info = t.mock.method(loggers.app, 'info', () => {});
    let backendOS = 'windows';
    const fetch = t.mock.method(globalThis, 'fetch', async (url) => {
      assert.equal(url, '/api/interface');
      return Response.json({
        interface: {
          interface_version: 2,
          name: 'controller-filter',
          resource: [],
          task: [],
          controller: [
            { name: 'adb', type: 'Adb' },
            { name: 'iphone', type: 'IOS', ios: { udid: 'test-udid', connection: 'USB' } },
            { name: 'ipad', type: 'IOS' },
            { name: 'portable', type: 'Custom', custom: { library: 'portable' } },
            {
              name: 'native',
              type: 'Custom',
              platforms: ['macos', 'linux'],
              custom: { library: 'native' },
            },
            {
              name: 'mobile',
              type: 'Custom',
              platforms: ['android'],
              custom: { library: 'mobile' },
            },
            { name: 'old-wayland', type: 'WlRoots' },
            { name: 'linux', type: 'Linux' },
          ],
        },
        backendOS,
      });
    });
    for (backendOS of ['windows', 'macos', 'linux', 'android']) {
      info.mock.resetCalls();
      const result = await autoLoadInterface();
      assert.deepEqual(
        result.interface.controller.map((controller: { name: string }) => controller.name),
        [
          'adb',
          'iphone',
          'ipad',
          'portable',
          ...(['linux', 'macos'].includes(backendOS) ? ['native'] : []),
          ...(backendOS === 'android' ? ['mobile'] : []),
          ...(backendOS === 'linux' ? ['linux'] : []),
        ],
      );
      const filterLogs = info.mock.calls
        .map((call) => String(call.arguments[0]))
        .filter((message) => message.startsWith('平台过滤:'));
      assert.equal(filterLogs.length, 1);
      assert.match(filterLogs[0], /WlRoots/);
    }
    assert.equal(fetch.mock.callCount(), 4);
  } finally {
    await server.close();
  }
});
