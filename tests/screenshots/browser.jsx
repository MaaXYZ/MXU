import React from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Provider as TooltipProvider } from '@radix-ui/react-tooltip';
import { Toaster } from 'sonner';
import { emit, listen } from '@tauri-apps/api/event';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { NotificationSection } from '@/components/settings/NotificationSection';
import { listenForPushTasks } from '@/services/notificationService';
import {
  captureRunLog,
  clearRunHistory,
  getPendingRunSave,
  initRunHistoryRecorder,
  loadRunHistory,
  markRunTaskFinished,
  markRunTaskStarted,
} from '@/services/runHistoryService';
import { buildPushMessage } from '@/utils/notificationMessage';
import { saveNotificationSettings } from '@/utils/notificationSettings';
import { useMaaAgentLogger, useMaaCallbackLogger } from '@/utils/useMaaCallbackLogger';
import { generateTaskPipelineOverride } from '@/utils/pipelineOverride';
import { AddTaskPanel } from '@/components/AddTaskPanel';
import { DashboardView } from '@/components/DashboardView';
import { TabBar } from '@/components/TabBar';
import { CustomAccentModal } from '@/components/settings/CustomAccentModal';
import { AppearanceSection } from '@/components/settings/AppearanceSection';
import { ExportLogsModal } from '@/components/settings/ExportLogsModal';
import { SelectDropdown } from '@/components/ui/SelectDropdown';
import { ConnectionPanel } from '@/components/ConnectionPanel';
import { ScreenshotPanel } from '@/components/ScreenshotPanel';
import { ActionItem } from '@/components/ActionItem';
import { TaskItem } from '@/components/TaskItem';
import { Toolbar } from '@/components/Toolbar';
import { useAppStore } from '@/stores/appStore';
import { maaService } from '@/services/maaService';
import { taskStartService } from '@/services/taskStartService';
import {
  MXU_LAUNCH_TASK_NAME,
  MXU_POWER_ENTRY,
  MXU_PUSH_ENTRY,
  MXU_PUSH_TASK_NAME,
  MXU_SLEEP_TASK_NAME,
  MXU_WEBHOOK_TASK_NAME,
} from '@/types/specialTasks';
import { buildTaskSharingText } from '@/utils/taskSharing';
import { packWirePayload } from '@/utils/tabExportImport';
import i18n from '@/i18n';

const id = 'dashboard-fixture';
const root = createRoot(document.getElementById('root'));
const render = (element) => flushSync(() => root.render(element));
const results = [];
const check = (name, actual) => results.push({ name, passed: Boolean(actual) });
const settle = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate) {
  for (let i = 0; i < 50 && !predicate(); i++) await settle(20);
}
const button = (key) =>
  [...document.querySelectorAll('button')].find((el) => el.title === i18n.t(key));
const click = (el) => flushSync(() => el.click());
const setInputValue = (field, value) => {
  // Use the native setter so React sees an actual input change.
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, value);
  flushSync(() => field.dispatchEvent(new Event('input', { bubbles: true })));
};
const press = (key) =>
  flushSync(() =>
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })),
  );
const escape = () =>
  flushSync(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
const openContextMenu = (el) =>
  flushSync(() => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })));
const menuAction = (key) =>
  [...document.querySelectorAll('button')].find((el) => el.textContent === i18n.t(key));
// Maps each unrevoked object URL to the label of the fixture frame it shows.
const liveUrls = new Map();
const createObjectURL = URL.createObjectURL.bind(URL);
const revokeObjectURL = URL.revokeObjectURL.bind(URL);
URL.createObjectURL = (blob) => {
  const url = createObjectURL(blob);
  liveUrls.set(url, blob.label);
  return url;
};
URL.revokeObjectURL = (url) => {
  liveUrls.delete(url);
  revokeObjectURL(url);
};
const screenshot = () =>
  liveUrls.get(document.querySelector('img[alt="Screenshot"]')?.getAttribute('src'));
const pixel = 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=';
const pixelBytes = Uint8Array.from(atob(pixel.split(',')[1]), (c) => c.charCodeAt(0));
const frame = (label) => Object.assign(new Blob([pixelBytes], { type: 'image/gif' }), { label });
function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

async function probe() {
  // The fixture blocks all network access, even if a new code path misses a mock.
  window.fetch = async () => {
    throw Error('Unexpected network access in screenshot fixture');
  };
  let oldFrame = deferred();
  let lateSubscribe = deferred();
  const leases = new Map();
  let delaySubscription = false;
  let subscriptions = 0,
    removals = 0,
    reads = 0;
  let holdFrame = false,
    currentFrame = pixel,
    failReads = 0;
  Object.assign(maaService, {
    screenshotSubscribe: async (_instance, subscriber) => {
      subscriptions++;
      if (delaySubscription) {
        delaySubscription = false;
        await lateSubscribe.promise;
      }
      leases.set(subscriber, Date.now());
    },
    screenshotUnsubscribe: async (_instance, subscriber) => {
      removals++;
      leases.delete(subscriber);
    },
    getCachedImage: async () => {
      reads++;
      if (failReads > 0) {
        failReads--;
        throw Error('fixture read failure');
      }
      return holdFrame ? oldFrame.promise.then(frame) : frame(currentFrame);
    },
    isRunning: async () => false,
    onCallback: async () => () => {},
  });
  useAppStore.setState({
    activeInstanceId: id,
    projectInterface: {
      name: 'Fixture',
      controller: [{ name: 'adb', type: 'Adb' }],
      resource: [{ name: 'r' }],
      task: [{ name: 'task', entry: 'entry' }],
    },
    instances: [
      {
        id,
        name: 'Fixture',
        isRunning: true,
        selectedTasks: [{ id: 'task-1', enabled: true, taskName: 'task', optionValues: {} }],
      },
    ],
    instanceConnectionStatus: { [id]: 'Connected' },
    instanceResourceLoaded: { [id]: true },
    instanceTaskStatus: { [id]: 'Running' },
    screenshotFrameRate: '5',
  });
  render(<DashboardView />);
  await waitFor(() => button('taskList.stopTasks') && screenshot() === pixel);
  check(
    'connected card shows Stop and a live frame',
    button('taskList.stopTasks') && screenshot() === pixel,
  );
  useAppStore.getState().setCurrentPage('dashboard');
  openContextMenu(document.querySelector('img[alt="Screenshot"]'));
  click(menuAction('contextMenu.fullscreen'));
  const preview = document.querySelector('[role="dialog"]');
  check(
    'fullscreen leaves the dashboard selected and escapes the transformed card grid',
    useAppStore.getState().currentPage === 'dashboard' &&
      preview?.parentElement.parentElement === document.body &&
      preview.contains(document.activeElement),
  );
  escape();
  check(
    'closing fullscreen restores card focus without opening the instance',
    !document.querySelector('[role="dialog"]') &&
      document.activeElement.textContent === 'Fixture' &&
      useAppStore.getState().currentPage === 'dashboard',
  );
  useAppStore.getState().setCurrentPage('main');
  const readsBeforeStreaming = reads;
  currentFrame = pixel + '#streamed';
  await settle(1000);
  check(
    'replaced Dashboard frames revoke their object URLs',
    reads > readsBeforeStreaming + 2 && liveUrls.size === 1 && screenshot() === currentFrame,
  );
  const anchorClick = HTMLAnchorElement.prototype.click;
  let savedUrl = null;
  let savedFrame = null;
  HTMLAnchorElement.prototype.click = function () {
    savedUrl = this.href;
    savedFrame = liveUrls.get(this.href);
  };
  const rightClickedFrame = screenshot();
  document
    .querySelector('img[alt="Screenshot"]')
    .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
  currentFrame = pixel + '#after-menu';
  await settle(1000);
  [...document.querySelectorAll('button')]
    .find((el) => el.textContent.includes(i18n.t('contextMenu.saveScreenshot')))
    ?.click();
  HTMLAnchorElement.prototype.click = anchorClick;
  await settle(1100);
  check(
    'saving after newer frames arrive saves the right-clicked frame and later revokes its URL',
    savedFrame === rightClickedFrame &&
      screenshot() === currentFrame &&
      savedUrl &&
      !liveUrls.has(savedUrl),
  );
  // Hold a frame in flight from this connection until its replacement has painted.
  holdFrame = true;
  const previousReads = reads;
  for (let i = 0; i < 12 && reads === previousReads; i++) await settle();
  check('old capture is in flight before disconnect', reads > previousReads);
  const removedBeforeDisconnect = removals;
  const subscribedBeforeDisconnect = subscriptions;
  useAppStore.getState().setInstanceConnectionStatus(id, 'Disconnected');
  await settle();
  check('disconnected active run still has a Stop control', button('taskList.stopTasks'));
  check(
    'disconnect releases subscription and clears frame',
    removals === removedBeforeDisconnect + 1 && !screenshot(),
  );
  check('a cleared frame revokes its object URL', liveUrls.size === 0);
  useAppStore.getState().updateInstance(id, { isRunning: false });
  await settle();
  check('disconnected idle card cannot start tasks', !button('taskList.startTasks'));
  useAppStore.getState().setInstanceResourceLoaded(id, false);
  holdFrame = false;
  currentFrame = pixel + '#new';
  useAppStore.getState().setInstanceConnectionStatus(id, 'Connected');
  await settle();
  check('connection waits for resource before enabling Start', !button('taskList.startTasks'));
  check(
    'new connection subscribes and paints independently',
    subscriptions === subscribedBeforeDisconnect + 1 && screenshot() === currentFrame,
  );
  const staleDashboardFrame = oldFrame;
  oldFrame = deferred();
  holdFrame = true;
  staleDashboardFrame.resolve(pixel + '#stale');
  await settle();
  check('old frame cannot replace the new connection frame', screenshot() === currentFrame);
  holdFrame = false;
  oldFrame.resolve(currentFrame);
  useAppStore.getState().setInstanceResourceLoaded(id, true);
  await settle();
  check(
    'resource restoration enables Start',
    button('taskList.startTasks') && !button('taskList.startTasks').disabled,
  );

  // Chromium advances virtual time. Backend TTL is 30s, including at the slowest frame rate.
  useAppStore.setState({ screenshotFrameRate: '0.033' });
  await settle();
  const leaseIsLive = () => leases.size === 1 && Date.now() - [...leases.values()][0] < 30_000;
  await settle(35_000);
  check('30s frame rate Dashboard keeps its lease beyond backend TTL', leaseIsLive());

  // Two independently mounted cards for the same instance must own distinct subscriptions.
  render(
    <>
      <DashboardView key="one" />
      <DashboardView key="two" />
    </>,
  );
  await settle();
  check('simultaneous Dashboard views hold independent subscriptions', leases.size === 2);
  render(
    <>
      <DashboardView key="one" />
    </>,
  );
  await settle();
  check('closing one view leaves the other subscribed', leaseIsLive());

  delaySubscription = true;
  useAppStore.setState({ screenshotFrameRate: '5' });
  await settle();
  useAppStore.setState({ screenshotFrameRate: '0.033' });
  await settle();
  lateSubscribe.resolve();
  await settle();
  check('late subscribe acknowledgement cannot leak or remove the newer lease', leaseIsLive());

  lateSubscribe = deferred();
  delaySubscription = true;
  useAppStore.setState({ screenshotFrameRate: '5' });
  await settle();
  const urlsBeforeUnmount = liveUrls.size;
  render(null);
  await settle();
  check(
    'unmounting a Dashboard revokes its object URL',
    urlsBeforeUnmount === 1 && liveUrls.size === 0,
  );
  lateSubscribe.resolve();
  await settle();
  const unmountedCount = subscriptions;
  await settle(12_000);
  check(
    'unmounted Dashboard releases a late acknowledgement and does not renew',
    leases.size === 0 && subscriptions === unmountedCount,
  );
  // The panel below represents a fresh backend session.
  leases.clear();
  useAppStore.setState({
    instanceResourceLoaded: { [id]: false },
    sidePanelExpanded: true,
    screenshotPanelExpanded: true,
    screenshotFrameRate: '0.033',
  });
  render(<ScreenshotPanel />);
  await settle();
  await settle(35_000);
  check('expanded screenshot panel renews beyond backend TTL', leaseIsLive());
  oldFrame = deferred();
  holdFrame = true;
  // The next capture is due in 25s at the slowest rate.
  await settle(26_000);
  useAppStore.getState().setInstanceConnectionStatus(id, 'Disconnected');
  await settle();
  holdFrame = false;
  currentFrame = pixel + '#panel-reconnected';
  useAppStore.getState().setInstanceConnectionStatus(id, 'Connected');
  await settle();
  check(
    'reconnected screenshot panel paints before the old capture returns',
    screenshot() === currentFrame,
  );
  const stalePanelFrame = oldFrame;
  oldFrame = deferred();
  holdFrame = true;
  stalePanelFrame.resolve(pixel + '#stale-panel');
  await settle();
  check('old capture cannot change a reconnected screenshot panel', screenshot() === currentFrame);
  holdFrame = false;
  oldFrame.resolve(currentFrame);
  // A tab switch must transfer the frame loop without waiting for the old 30s timer.
  const other = 'dashboard-fixture-other';
  currentFrame = pixel + '#panel-other';
  useAppStore.setState({
    activeInstanceId: other,
    instanceConnectionStatus: { [id]: 'Connected', [other]: 'Connected' },
    instanceScreenshotStreaming: { [id]: true, [other]: true },
  });
  await settle();
  check(
    'switching instances starts the selected screenshot panel immediately',
    screenshot() === currentFrame,
  );
  useAppStore.getState().setScreenshotPanelExpanded(false);
  await settle();
  const foldedCount = subscriptions;
  const foldedReads = reads;
  await settle(31_000);
  check(
    'folded screenshot panel releases its lease and stops renewing',
    leases.size === 0 && subscriptions === foldedCount,
  );
  check('folding prevents an old timer from reading another screenshot', reads === foldedReads);
  useAppStore.setState({
    screenshotFrameRate: '5',
    screenshotPanelExpanded: true,
  });
  await settle();
  button('screenshot.stopStream')?.click();
  await settle();
  const pausedReads = reads;
  await settle(11_000);
  check(
    'manual panel pause keeps the screenshot and suspends reads and subscription',
    leases.size === 0 &&
      reads === pausedReads &&
      screenshot() === currentFrame &&
      button('screenshot.startStream'),
  );
  failReads = 19;
  button('screenshot.startStream')?.click();
  await settle(4100);
  check(
    'a successful panel capture after 19 failures keeps streaming',
    failReads === 0 && button('screenshot.stopStream'),
  );
  failReads = 20;
  await settle(4200);
  check(
    '20 consecutive panel failures stop capture and release the lease',
    failReads === 0 && button('screenshot.startStream') && leases.size === 0,
  );
  // A pause belongs to its instance; another tab's active stream must survive.
  useAppStore.setState({ activeInstanceId: id });
  await settle();
  check('returning to a streaming tab resumes immediately', leaseIsLive());
  useAppStore.setState({ activeInstanceId: other });
  await settle();
  check(
    'switching to a paused tab preserves its pause',
    leases.size === 0 && button('screenshot.startStream'),
  );
  useAppStore.setState({ activeInstanceId: id });
  await settle();
  check("a paused tab does not clear another tab's streaming state", leaseIsLive());
  check(
    'the screenshot panel keeps only its displayed object URL',
    liveUrls.size === 1 && screenshot() === currentFrame,
  );
}

async function probeProjectConnections() {
  const desktop = {
    name: 'desktop',
    type: 'Win32',
    win32: {
      class_regex: '^UnityWndClass$',
      window_regex: '^Endfield$',
      mouse: 'AnchoredTouch',
      keyboard: 'PostMessage',
    },
  };
  const phone = { name: 'phone', type: 'Adb' };
  const pipeline = { Launch: { action: 'BindTarget', win32: { window_regex: '^Game$' } } };
  const task = { name: 'launch', entry: 'Launch', pipeline_override: pipeline };
  const windows = [{ handle: 42, window_name: 'Endfield', class_name: 'UnityWndClass' }];
  const searches = [];
  const connections = [];
  let callback;
  let submitted;
  Object.assign(maaService, {
    onCallback: async (listener) => {
      callback = listener;
      return () => {};
    },
    getVersion: async () => 'v6.1.0-beta.1',
    createInstance: async () => {},
    destroyInstance: async () => {},
    isWorkstationLocked: async () => false,
    getProcessPathFromHwnd: async () => '',
    findWin32Windows: async (...filters) => {
      searches.push(filters);
      return windows;
    },
    findAdbDevices: async () => [{ name: 'Emulator', address: 'localhost:5555' }],
    connectController: async (_id, config) => {
      const ctrl_id = 200 + connections.push(config);
      callback('Controller.Action.Succeeded', { ctrl_id });
      return ctrl_id;
    },
    getInstanceState: async () => ({ connectionStatus: 'Connected', resourceLoaded: true }),
    startTasks: async (_id, configs) => {
      submitted = configs;
      return [42];
    },
  });
  const instance = (controller, savedDevice) => ({
    id: controller.name,
    name: controller.name,
    controllerName: controller.name,
    isRunning: false,
    savedDevice,
    selectedTasks: [{ id: 'launch', taskName: task.name, enabled: true, optionValues: {} }],
  });
  const legacyDesktop = instance(desktop, {
    localConnection: { type: 'Win32ChildSession' },
    deferredWin32Target: true,
    windowName: 'Endfield',
  });
  useAppStore.setState({
    activeInstanceId: desktop.name,
    maaVersion: 'v6.1.0-beta.1',
    projectInterface: {
      name: 'PI fixture',
      controller: [desktop, phone],
      resource: [{ name: 'Base', path: ['./resources'] }],
      task: [task],
    },
    cachedWin32Windows: [{ handle: 7, window_name: 'Other', class_name: 'Unrelated' }],
    selectedController: { desktop: desktop.name, phone: phone.name },
    selectedResource: { desktop: 'Base', phone: 'Base' },
    instances: [
      legacyDesktop,
      instance(phone, { localConnection: { type: 'HarmonyOS' }, adbDeviceName: 'Emulator' }),
    ],
    instanceConnectionStatus: {},
    instanceResourceLoaded: {},
  });
  render(<ConnectionPanel />);
  await waitFor(() => connections.length === 1);
  check(
    'Win32 reconnect uses the project filters and a real handle despite legacy overrides',
    searches[0]?.join() === '^UnityWndClass$,^Endfield$' &&
      connections[0]?.type === 'Win32' &&
      connections[0].handle === 42 &&
      connections[0].mouse_method === 1024 &&
      connections[0].keyboard_method === 4,
  );
  const deviceButton = () => document.querySelector('[data-inspector-field="device"]');
  const expandConnection = () =>
    document.querySelector('[aria-controls="connection-content"][aria-expanded="false"]')?.click();
  expandConnection();
  await settle();
  deviceButton()?.click();
  await settle();
  const menuFor = (trigger) => document.getElementById(trigger.getAttribute('aria-controls'));
  const items = menuFor(deviceButton())?.querySelectorAll('button');
  check(
    'Win32 offers only the matching window and no transport selector',
    !document.querySelector('#connection-content select') &&
      items?.length === 1 &&
      items[0].textContent.includes('Endfield'),
  );
  useAppStore.setState({ activeInstanceId: phone.name });
  await waitFor(() => connections.length >= 2);
  check(
    'Adb reconnect cannot be redirected to HarmonyOS',
    !document.querySelector('#connection-content select') &&
      connections.at(-1)?.type === 'Adb' &&
      connections.at(-1)?.address === 'localhost:5555',
  );

  useAppStore.setState({
    activeInstanceId: desktop.name,
    instances: [legacyDesktop],
    instanceConnectionStatus: { desktop: 'Disconnected' },
    instanceResourceLoaded: { desktop: true },
  });
  render(<Toolbar showAddPanel={false} onToggleAddPanel={() => {}} />);
  await settle();
  const started = await taskStartService.start(legacyDesktop);
  check(
    'task startup finds a real window and forwards the project BindTarget unchanged',
    started &&
      searches.length === 2 &&
      searches[1].join() === '^UnityWndClass$,^Endfield$' &&
      connections.at(-1)?.type === 'Win32' &&
      connections.at(-1).handle === 42 &&
      connections.at(-1).mouse_method === 1024 &&
      connections.at(-1).keyboard_method === 4 &&
      JSON.stringify(JSON.parse(submitted[0].pipeline_override)) === JSON.stringify([pipeline]),
  );

  render(null);
  const originalFind = maaService.findControllerTargets;
  const device = { name: 'Tablet', hdc_path: '/tools/hdc', hdc_serial: '123' };
  const page = { title: 'PI', url: 'https://example.org', target_id: 'tab' };
  maaService.findControllerTargets = async (_, kind) => [kind === 'Browser' ? page : device];
  for (const [controller, saved, expected] of [
    [{ name: 'child', type: 'Win32ChildSession' }, {}, 'Win32ChildSession'],
    [
      { name: 'cold', type: 'Win32', win32: { deferred_binding: true } },
      { windowName: 'Endfield' },
      'Win32Deferred',
    ],
    [{ name: 'hdc', type: 'HarmonyOS' }, { harmonyos: device }, 'HarmonyOS'],
    [{ name: 'web', type: 'Browser' }, { browser: { target_id: 'tab' } }, 'Browser'],
    [
      { name: 'launch', type: 'Browser', browser: { connection: 'Launch', url: page.url } },
      {},
      'Browser',
    ],
  ]) {
    const id = controller.name;
    const count = connections.length;
    useAppStore.setState({
      activeInstanceId: id,
      instances: [instance(controller, saved)],
      projectInterface: { ...useAppStore.getState().projectInterface, controller: [controller] },
      selectedController: { [id]: id },
      instanceConnectionStatus: {},
      instanceResourceLoaded: {},
    });
    render(<ConnectionPanel />);
    await settle();
    button('controller.connect')?.click();
    await waitFor(() => connections.length > count);
    const config = connections.at(-1);
    check(
      `PI selects ${id} without a Win32 search`,
      searches.length === 2 &&
        config?.type === expected &&
        config.name === id &&
        (id !== 'hdc' || (config.hdc_path === device.hdc_path && config.hdc_serial === '123')) &&
        (id !== 'web' || config.target_id === 'tab') &&
        (id !== 'launch' || config.target_id === ''),
    );
    render(null);
  }
  const child = { name: 'child', type: 'Win32ChildSession' };
  useAppStore.setState({
    activeInstanceId: child.name,
    instances: [instance(child)],
    projectInterface: {
      ...useAppStore.getState().projectInterface,
      controller: [desktop, child],
      pretask: [{ exec: 'prepare.exe' }],
    },
    selectedController: { child: child.name },
    instanceConnectionStatus: { child: 'Connected' },
    instanceResourceLoaded: { child: true },
    screenshotPanelExpanded: true,
  });
  const item = (taskName, optionValues = {}) => (
    <TaskItem instanceId="child" task={{ id: taskName, taskName, enabled: true, optionValues }} />
  );
  const hints = (key) => document.body.textContent.split(i18n.t('controller.' + key)).length - 1;
  render(
    <>
      <ConnectionPanel />
      <ScreenshotPanel />
      <ActionItem
        instanceId="child"
        action={{ id: 'pre', program: 'pre.exe' }}
        index={0}
        total={1}
      />
      {item('__MXU_PRETASK__prepare.exe')}
      {item(task.name)}
      {item('__MXU_LAUNCH__')}
      {item('__MXU_KILLPROC__', { __MXU_KILLPROC_SELF_OPTION__: { type: 'switch', value: false } })}
    </>,
  );
  await settle();
  check(
    'child session keeps the preview open and warns on host programs and termination by name',
    useAppStore.getState().screenshotPanelExpanded &&
      hints('childSessionHint') === 1 &&
      hints('childLaunchHint') === 3 &&
      hints('childTerminateHint') === 1,
  );
  useAppStore.setState({ screenshotPanelExpanded: false, instanceResourceLoaded: {} });
  await settle();
  useAppStore.setState({ instanceResourceLoaded: { child: true } });
  await settle();
  check(
    'child session respects a manually folded preview',
    !useAppStore.getState().screenshotPanelExpanded,
  );
  useAppStore.setState({
    screenshotPanelExpanded: true,
    selectedController: { child: desktop.name },
  });
  await settle();
  check(
    'switching to Win32 restores auto-fold and removes the child session hints',
    !useAppStore.getState().screenshotPanelExpanded &&
      !hints('childSessionHint') &&
      !hints('childLaunchHint') &&
      !hints('childTerminateHint'),
  );
  useAppStore.setState({ selectedController: { child: child.name } });
  render(
    item('__MXU_KILLPROC__', { __MXU_KILLPROC_SELF_OPTION__: { type: 'switch', value: true } }),
  );
  check('ending MXU itself needs no process name warning', !hints('childTerminateHint'));
  render(null);

  const mount = async (controller, saved) => {
    const current = instance(controller, saved);
    const { id } = current;
    useAppStore.setState({
      activeInstanceId: id,
      instances: [current],
      projectInterface: { ...useAppStore.getState().projectInterface, controller: [controller] },
      selectedController: { [id]: id },
      selectedResource: { [id]: 'Base' },
      instanceConnectionStatus: { [id]: 'Disconnected' },
      instanceResourceLoaded: { [id]: true },
    });
    render(
      <>
        <Toolbar showAddPanel={false} onToggleAddPanel={() => {}} />
        <ConnectionPanel />
      </>,
    );
    await settle();
    return current;
  };
  const connect = maaService.connectController;
  const initialProject = useAppStore.getState().projectInterface;
  const previousConnections = connections.length;
  await mount({ name: 'missing-adb', type: 'Adb' }, { adbDeviceName: 'Old device' });
  const autoMenu = menuFor(deviceButton());
  check(
    'a missing saved device opens a positioned list on the first scan without a trigger click',
    autoMenu?.textContent.includes('Emulator') &&
      autoMenu.parentElement === document.body &&
      (autoMenu.style.top || autoMenu.style.bottom) &&
      connections.length === previousConnections,
  );
  press('ArrowDown');
  check('arrow keys reach the available device', autoMenu?.contains(document.activeElement));
  press('Escape');
  check(
    'Escape returns to the device field without connecting',
    deviceButton().ariaExpanded === 'false' &&
      document.activeElement === deviceButton() &&
      useAppStore.getState().instanceConnectionStatus['missing-adb'] === 'Disconnected',
  );
  useAppStore.setState({
    projectInterface: {
      ...useAppStore.getState().projectInterface,
      resource: [{ name: 'Base' }, { name: 'Other', controller: ['desktop'] }, { name: 'Extra' }],
    },
  });
  await settle();
  const resource = document.querySelector('[data-inspector-field="resource"]');
  resource.focus();
  press('ArrowDown');
  const resources = menuFor(resource);
  check(
    'resource picker opens on the current selection and shows incompatible resources as disabled',
    resources?.contains(document.activeElement) &&
      document.activeElement.textContent.includes('Base') &&
      resources.querySelector('button:disabled')?.textContent.includes('Other'),
  );
  press('ArrowDown');
  check(
    'keyboard skips incompatible resources',
    document.activeElement.textContent.includes('Extra') &&
      resources?.contains(document.activeElement),
  );
  press('Escape');
  check(
    'Escape dismisses the resource picker without switching',
    resource.ariaExpanded === 'false' &&
      document.activeElement === resource &&
      useAppStore.getState().selectedResource['missing-adb'] === 'Base',
  );
  click(resource);
  const reopened = menuFor(resource);
  click(document.querySelector('[aria-controls="connection-content"]'));
  check(
    'collapsing the connection panel also removes its portal',
    reopened && !reopened.isConnected && !menuFor(resource),
  );
  render(null);
  useAppStore.setState({ projectInterface: initialProject });
  const first = await mount({ name: 'first-hdc', type: 'HarmonyOS' });
  const count = connections.length;
  maaService.connectController = async (...args) => {
    await settle(100);
    return connect(...args);
  };
  const firstStarted = await taskStartService.start(first);
  await settle(150);
  check(
    'saving a newly connected HDC device does not trigger a second connection',
    firstStarted &&
      connections.length === count + 1 &&
      useAppStore.getState().instances[0].savedDevice?.harmonyos?.hdc_serial === device.hdc_serial,
  );
  render(null);

  const browser = { name: 'tabs', type: 'Browser' };
  maaService.connectController = connect;
  const fresh = await mount(browser);
  const before = connections.length;
  check(
    'a sole page still requires user selection before task startup',
    !(await taskStartService.start(fresh)) && connections.length === before,
  );
  render(null);

  maaService.findControllerTargets = async () => [
    page,
    { ...page, title: 'Other', target_id: 'other' },
  ];
  await mount(browser, { browser: { target_id: page.target_id } });
  await waitFor(() => useAppStore.getState().instanceConnectionStatus.tabs === 'Connected');
  expandConnection();
  await settle();
  deviceButton()?.click();
  await settle();
  let attempted;
  const destroyed = [];
  maaService.destroyInstance = async (id) => destroyed.push(id);
  maaService.connectController = async (_, config) => {
    attempted = config.target_id;
    throw new Error('BROWSER_PAGE_NOT_FOUND');
  };
  [...(menuFor(deviceButton())?.querySelectorAll('button') ?? [])]
    .find((el) => el.textContent.includes('Other'))
    ?.click();
  await settle();
  check(
    'a disappeared page cannot replace the last connected target',
    attempted === 'other' &&
      destroyed.pop() === browser.name &&
      useAppStore.getState().instanceConnectionStatus.tabs === 'Disconnected' &&
      useAppStore.getState().instances[0].savedDevice.browser.target_id === page.target_id,
  );
  render(null);

  const local = { executable: '/local/chrome', user_data_dir: '/local/profile' };
  const launch = await mount(
    { name: 'owned', type: 'Browser', browser: { connection: 'Launch', url: page.url } },
    { browser: local },
  );
  for (const success of [false, true]) {
    if (success) maaService.connectController = connect;
    button('controller.connect')?.click();
    await settle();
    const saved = useAppStore.getState().instances[0].savedDevice.browser;
    check(
      `Web Launch preserves desktop paths on ${success ? 'success' : 'failure'}`,
      useAppStore.getState().instanceConnectionStatus.owned ===
        (success ? 'Connected' : 'Disconnected') &&
        saved.executable === local.executable &&
        saved.user_data_dir === local.user_data_dir,
    );
  }
  render(null);
  useAppStore.setState({ instances: [launch, first] });
  useAppStore.getState().startTabCloseAnimation(launch.id);
  await settle(160);
  check('closing a tab releases its backend instance', destroyed.join() === launch.id);

  const invalid = await mount({ name: 'invalid', type: 'Browser' });
  render(<Toolbar showAddPanel={false} onToggleAddPanel={() => {}} />);
  await settle();
  const { setPreActionStop, runAction } = maaService;
  maaService.setPreActionStop = async () => {};
  maaService.runAction = async () => 0;
  let attempts = 0;
  maaService.findControllerTargets = async () => {
    attempts++;
    throw new Error('PI_CONTROLLER_METHOD_INVALID: browser.regex');
  };
  const invalidStarted = await taskStartService.start({
    ...invalid,
    savedDevice: { browser: { target_id: page.target_id } },
    preActions: [{ program: 'launch', enabled: true }],
  });
  check(
    'invalid page filters fail immediately after pre-actions',
    !invalidStarted && attempts === 1,
  );
  render(null);
  Object.assign(maaService, { setPreActionStop, runAction });
  maaService.findControllerTargets = originalFind;

  const custom = { name: 'custom', type: 'Custom', custom: { library: 'fixture' } };
  const other = { ...instance(custom), id: 'other' };
  for (const result of ['Succeeded', 'Failed']) {
    const ctrl_id = result === 'Succeeded' ? 301 : 302;
    maaService.connectController = async () => ctrl_id;
    useAppStore.setState({
      activeInstanceId: custom.name,
      instances: [instance(custom), other],
      projectInterface: { ...useAppStore.getState().projectInterface, controller: [custom] },
      selectedController: { custom: custom.name, other: custom.name },
      instanceConnectionStatus: { custom: 'Disconnected', other: 'Disconnected' },
      instanceResourceLoaded: {},
    });
    render(<ConnectionPanel />);
    await settle();
    button('controller.connect')?.click();
    await waitFor(() => useAppStore.getState().ctrlIdToName[ctrl_id] !== undefined);
    useAppStore.getState().restoreBackendStates(
      {
        instances: result === 'Succeeded' ? { custom: { connected: false } } : {},
        cachedAdbDevices: [],
        cachedWin32Windows: [],
        cachedWlrootsSockets: [],
        cachedGamescopeInstances: [],
      },
      { skipRunningState: true },
    );
    await settle();
    check(
      `pending connection survives a ${result === 'Succeeded' ? 'disconnected' : 'missing'} backend snapshot`,
      useAppStore.getState().instanceConnectionStatus.custom === 'Connecting' &&
        button('controller.connect')?.disabled,
    );
    useAppStore.setState({ activeInstanceId: other.id });
    await settle();
    callback(`Controller.Action.${result}`, { ctrl_id });
    const expected = result === 'Succeeded' ? 'Connected' : 'Disconnected';
    await waitFor(() => useAppStore.getState().instanceConnectionStatus.custom === expected);
    await settle();
    const connect = button('controller.connect');
    check(
      `late connection result (${result}) stays with the original instance`,
      useAppStore.getState().instanceConnectionStatus.custom === expected &&
        connect &&
        !connect.disabled &&
        !document.body.textContent.includes(i18n.t('controller.connectionFailed')),
    );
    render(null);
  }
}

async function probeDashboardQueue() {
  const instanceId = 'queue-filter';
  const incompatible = {
    id: 'wrong-device',
    taskName: 'WindowsTask',
    enabled: true,
    optionValues: {},
  };
  const once = {
    id: 'once',
    taskName: 'AndroidTask',
    enabled: false,
    runOnce: true,
    optionValues: {},
  };
  useAppStore.setState({
    currentPage: 'dashboard',
    activeInstanceId: instanceId,
    instances: [
      {
        id: instanceId,
        name: 'Mixed queue',
        controllerName: 'android',
        isRunning: false,
        selectedTasks: [incompatible],
      },
    ],
    projectInterface: {
      name: 'Queue fixture',
      controller: [
        { name: 'windows', type: 'Win32' },
        { name: 'android', type: 'Adb' },
      ],
      resource: [{ name: 'r' }],
      task: [
        { name: 'WindowsTask', entry: 'Windows', controller: ['windows'] },
        { name: 'AndroidTask', entry: 'Android', controller: ['android'] },
      ],
    },
    instanceConnectionStatus: { [instanceId]: 'Connected' },
    instanceResourceLoaded: { [instanceId]: true },
  });
  let submitted;
  maaService.startTasks = async (_id, tasks) => {
    submitted = tasks;
    return [31];
  };
  render(
    <>
      <Toolbar showAddPanel={false} onToggleAddPanel={() => {}} />
      <DashboardView />
    </>,
  );
  await settle();
  check(
    'an incompatible checked task cannot enable dashboard Start',
    !button('taskList.startTasks'),
  );
  useAppStore.getState().updateInstance(instanceId, { selectedTasks: [incompatible, once] });
  await settle();
  flushSync(() => useAppStore.getState().beginInstanceStarting(instanceId));
  const replies = [];
  document.dispatchEvent(
    new CustomEvent('mxu-start-tasks', {
      detail: { source: 'hotkey', onSettled: (started) => replies.push(started) },
    }),
  );
  check(
    'dashboard keeps one shortcut handler and blocks duplicate starts without rendering the toolbar',
    !document.querySelector('[data-skin-slot="toolbar"]') &&
      button('taskList.startingTasks')?.disabled &&
      replies.length === 1 &&
      replies[0] === false &&
      !submitted,
  );
  flushSync(() => useAppStore.getState().endInstanceStarting(instanceId));
  const start = button('taskList.startTasks');
  check('a compatible run-once task enables dashboard Start', start && !start.disabled);
  const { backendOS } = useAppStore.getState();
  useAppStore.setState({ backendOS: 'macos', installStatus: 'installing' });
  start?.click();
  await settle();
  check(
    'dashboard blocks task starts during a macOS update',
    !submitted && !useAppStore.getState().instanceStarting[instanceId],
  );
  useAppStore.getState().setInstallStatus('idle');
  start?.click();
  await waitFor(() => submitted);
  check(
    'dashboard submits only the compatible run-once entry for the saved controller',
    submitted?.length === 1 && submitted[0].selected_task_id === 'once',
  );
  useAppStore.setState({ backendOS });
}

async function probeClipboardTaskImport() {
  const instanceId = 'clipboard-import';
  const sourceId = 'clipboard-source';
  const copyTargetId = 'copy-target';
  const makeTask = (taskName, enabled = true) => ({
    id: taskName,
    taskName,
    enabled,
    optionValues: {},
  });
  const project = {
    name: 'Clipboard fixture',
    controller: [
      { name: 'android', type: 'Adb' },
      { name: 'windows', type: 'Win32' },
    ],
    resource: [{ name: 'Base' }],
    task: [
      { name: 'Normal', entry: 'Normal' },
      { name: 'Disabled', entry: 'Disabled' },
      { name: 'OtherController', entry: 'OtherController', controller: ['windows'] },
      { name: 'OtherResource', entry: 'OtherResource', resource: ['Other'] },
    ],
  };
  const original = makeTask('Normal');
  const sourceTask = { ...original, enabledByController: { windows: false, android: false } };
  useAppStore.setState({
    activeInstanceId: instanceId,
    instances: [
      { id: instanceId, name: 'Clipboard', isRunning: false, selectedTasks: [original] },
      { id: sourceId, name: 'Source', isRunning: false, selectedTasks: [sourceTask] },
      { id: copyTargetId, name: 'Copy target', isRunning: false, selectedTasks: [] },
    ],
    projectInterface: project,
    selectedController: { [sourceId]: 'windows', [copyTargetId]: 'android' },
  });
  const store = useAppStore.getState();
  check(
    'cross-config copy resolves the target state and keeps the live source state',
    store.copyTaskToInstance(sourceId, sourceTask.id, copyTargetId) &&
      useAppStore
        .getState()
        .instances.find((instance) => instance.id === copyTargetId)
        .selectedTasks.some(
          (task) => !task.enabled && task.enabledByController?.windows === true,
        ) &&
      sourceTask.enabledByController.windows === false,
  );
  let queued = 0;
  maaService.runTask = async () => ++queued;
  const tasks = [
    sourceTask,
    makeTask('Disabled', false),
    makeTask('OtherController'),
    makeTask('OtherResource'),
    makeTask(MXU_LAUNCH_TASK_NAME),
  ];
  const selected = () => useAppStore.getState().instances[0].selectedTasks;
  const read = deferred();
  let clipboard = read.promise;
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { readText: () => clipboard },
  });
  render(
    <TooltipProvider>
      <AddTaskPanel />
      <Toaster />
    </TooltipProvider>,
  );
  const importButton = () =>
    [...document.querySelectorAll('button')].find(
      (el) => el.getAttribute('aria-label') === i18n.t('addTaskPanel.importFromClipboard'),
    );
  const text = await buildTaskSharingText(
    tasks,
    project.name,
    undefined,
    undefined,
    undefined,
    'windows',
  );
  importButton().click();
  useAppStore.getState().updateInstance(instanceId, { isRunning: true });
  read.resolve(text);
  await waitFor(() => selected().length === 6);
  check(
    'clipboard imports only update configuration when a run starts during clipboard access',
    queued === 0 &&
      selected()[0] === original &&
      selected()
        .slice(1)
        .map(({ taskName }) => taskName)
        .join() === tasks.map(({ taskName }) => taskName).join() &&
      selected()[2]?.enabled === false,
  );
  check(
    'clipboard import resolves controller state and disables incompatible controller and resource tasks',
    selected()[1]?.enabled === false &&
      selected()[1]?.enabledByController?.windows === true &&
      selected()[3]?.enabled === false &&
      selected()[4]?.enabled === false &&
      selected()[4]?.enabledByController?.android === false,
  );
  check(
    'clipboard-imported system operations are disabled without restoring controller states',
    selected()[5]?.taskName === MXU_LAUNCH_TASK_NAME &&
      selected()[5]?.enabled === false &&
      Object.values(selected()[5]?.enabledByController ?? {}).every((enabled) => !enabled),
  );

  clipboard = await buildTaskSharingText([makeTask(MXU_PUSH_TASK_NAME)], project.name);
  importButton().click();
  await waitFor(() => selected().length === 7);
  check(
    'clipboard import leaves push disabled and does not enqueue it into an already running instance',
    queued === 0 &&
      selected().length === 7 &&
      selected()[6]?.taskName === MXU_PUSH_TASK_NAME &&
      !selected()[6].enabled,
  );

  const before = selected();
  const validWireTask = { i: 'wire-task', tn: 'Normal', e: true, ov: {} };
  const data = await packWirePayload({ t: [validWireTask, { ...validWireTask, e: 'false' }] });
  clipboard = `${project.name}://task-sharing/v1/${data}`;
  importButton().click();
  const formatError = i18n.t('addTaskPanel.importTaskFailed');
  await waitFor(() => document.body.textContent.includes(formatError));
  check(
    'malformed clipboard tasks show a format error without a partial import',
    selected() === before,
  );

  clipboard = await buildTaskSharingText(
    [makeTask('Normal'), makeTask(MXU_WEBHOOK_TASK_NAME)],
    project.name,
  );
  importButton().click();
  const error = i18n.t('addTaskPanel.importTaskNotFound', { taskName: MXU_WEBHOOK_TASK_NAME });
  await waitFor(() => document.body.textContent.includes(error));
  check(
    'hidden Webhook tasks cause the whole clipboard import to be rejected',
    document.body.textContent.includes(error) && selected() === before && queued === 0,
  );

  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      readText: async () => {
        throw new DOMException('Access denied', 'NotAllowedError');
      },
    },
  });
  importButton().click();
  const clipboardError = i18n.t('addTaskPanel.importClipboardReadFailed');
  await waitFor(() => document.body.textContent.includes(clipboardError));
  check(
    'denied clipboard access shows a dedicated error without changing the configuration',
    selected() === before,
  );

  useAppStore.setState({
    activeInstanceId: instanceId,
    instances: [
      {
        id: instanceId,
        name: 'Clipboard',
        isRunning: false,
        controllerName: 'android',
        resourceName: 'Base',
        selectedTasks: [makeTask(MXU_SLEEP_TASK_NAME)],
      },
      ...Array.from({ length: 6 }, (_, index) => ({
        id: `menu-target-${index}`,
        name: `Target ${index + 1}`,
        isRunning: false,
        selectedTasks: [],
      })),
    ],
    projectInterface: {
      ...project,
      task: [...project.task, { name: 'Normal', entry: 'Normal' }],
    },
  });
  render(<TaskItem instanceId={instanceId} task={makeTask(MXU_SLEEP_TASK_NAME)} />);
  const taskCard = document.querySelector('[data-skin-slot="task-item"]');
  openContextMenu(taskCard);
  const copyMenuItem = menuAction('contextMenu.copyTaskTo');
  copyMenuItem?.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
  await settle();
  const copySubmenu = copyMenuItem?.parentElement?.querySelector('[role="menu"]');
  if (copySubmenu) copySubmenu.classList.remove('hidden');
  check(
    'copy submenu with more than six options is scrollable and fits the viewport',
    !!copySubmenu &&
      getComputedStyle(copySubmenu).overflowY === 'auto' &&
      copySubmenu.getBoundingClientRect().height <= window.innerHeight - 16,
  );
  if (copySubmenu) {
    const lastAction = [...copySubmenu.querySelectorAll('button')].at(-1);
    copySubmenu.scrollTop = copySubmenu.scrollHeight;
    const submenuRect = copySubmenu.getBoundingClientRect();
    const lastActionRect = lastAction?.getBoundingClientRect();
    check(
      'all copy submenu actions fit in the scrollable viewport',
      !!lastActionRect &&
        lastActionRect.top >= submenuRect.top &&
        lastActionRect.bottom <= submenuRect.bottom,
    );
  }
  render(null);

  useAppStore.setState({
    activeInstanceId: instanceId,
    instances: [
      {
        id: instanceId,
        name: 'Webhook',
        isRunning: false,
        selectedTasks: [makeTask(MXU_WEBHOOK_TASK_NAME)],
      },
    ],
  });
  render(<TaskItem instanceId={instanceId} task={makeTask(MXU_WEBHOOK_TASK_NAME)} />);
  openContextMenu(document.querySelector('[data-skin-slot="task-item"]'));
  const webhookCopyMenuItem = menuAction('contextMenu.copyTaskTo');
  webhookCopyMenuItem?.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
  await settle();
  check(
    'legacy Webhook task copy menu hides clipboard sharing and its separator',
    !!webhookCopyMenuItem &&
      !!menuAction('contextMenu.createTaskCopy') &&
      ![...document.querySelectorAll('button')].some(
        (button) => button.textContent === i18n.t('contextMenu.copyTaskToClipboard'),
      ),
  );
  render(null);

  useAppStore.setState({
    activeInstanceId: instanceId,
    instances: [
      {
        id: instanceId,
        name: 'Clipboard',
        isRunning: false,
        selectedTasks: [makeTask('Normal')],
      },
      { id: copyTargetId, name: 'Target', isRunning: false, selectedTasks: [] },
    ],
    projectInterface: {
      ...project,
      task: [...project.task, { name: 'Normal', entry: 'Normal' }],
    },
  });
  render(<TaskItem instanceId={instanceId} task={makeTask('Normal')} />);
  const normalTaskCard = document.querySelector('[data-skin-slot="task-item"]');
  openContextMenu(normalTaskCard);
  const normalCopyMenuItem = menuAction('contextMenu.copyTaskTo');
  normalCopyMenuItem?.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
  await settle();
  const menuOpenedBeforeRun = !!normalCopyMenuItem && !!document.querySelector('[role="menu"]');
  useAppStore.getState().updateInstance(instanceId, { isRunning: true });
  await settle();
  check(
    'an open task context menu closes when its source instance starts',
    menuOpenedBeforeRun && !document.querySelector('[role="menu"]'),
  );
  render(<TaskItem instanceId={instanceId} task={{ ...makeTask('Normal'), enabled: false }} />);
  const checkbox = document.querySelector('[data-skin-slot="task-item"] [role="checkbox"]');
  check(
    'the compact task keeps its named, disabled checkbox while other tasks run',
    checkbox?.disabled && checkbox.ariaChecked === 'false' && checkbox.ariaLabel === 'Normal',
  );
  render(null);
}

async function probePageNavigation() {
  render(null);
  useAppStore.setState({
    currentPage: 'main',
    activeInstanceId: 'one',
    instances: [
      { id: 'one', name: 'First', selectedTasks: [] },
      { id: 'two', name: 'Second', selectedTasks: [] },
    ],
    recentlyClosed: [{ id: 'old', name: 'Restored', tasks: [], closedAt: Date.now() }],
  });
  render(<TabBar />);
  const settings = button('titleBar.settings');
  const dashboard = button('dashboard.toggle');
  const currentTab = () => document.querySelector('[aria-current="page"]')?.textContent;
  click(settings);
  check(
    'settings replaces the active instance highlight',
    settings.ariaPressed === 'true' && dashboard.ariaPressed === 'false' && !currentTab(),
  );
  click(dashboard);
  check(
    'dashboard replaces settings without selecting an instance',
    settings.ariaPressed === 'false' && dashboard.ariaPressed === 'true' && !currentTab(),
  );
  click(settings);
  click(settings);
  check('toggling settings off returns to the original instance', currentTab() === 'First');
  click(settings);
  click(document.querySelector('button[title="Second"]'));
  check(
    'selecting an instance exits settings',
    currentTab() === 'Second' && settings.ariaPressed === 'false',
  );
  const store = useAppStore.getState();
  click(settings);
  store.setSettingsTargetSection('update');
  store.createInstance('Background', true);
  store.setActiveInstance('one');
  store.openInstance(store.reopenRecentlyClosed('missing'));
  check(
    'background selection and unsuccessful restore do not navigate',
    useAppStore.getState().currentPage === 'settings' &&
      useAppStore.getState().settingsTargetSection === 'update',
  );
  click(button('titleBar.newTab'));
  check(
    'new tab opens the workspace and clears any pending settings jump',
    currentTab() === useAppStore.getState().instances.at(-1).name &&
      useAppStore.getState().settingsTargetSection === null,
  );
  click(dashboard);
  openContextMenu(document.querySelector('button[title="First"]'));
  click(menuAction('contextMenu.duplicateTab'));
  check(
    'a duplicate opens from the dashboard',
    currentTab() === 'First' + i18n.t('common.copySuffix'),
  );
  click(settings);
  await settle();
  const list = document.querySelector('[data-skin-slot="tabs-list"]');
  // The fixture has no app CSS. Reproduce an overflowing tab strip.
  list.style.cssText = 'display:flex; overflow:auto; width:140px';
  for (const tab of list.querySelectorAll('[data-skin-slot="tab"]')) tab.style.flex = '0 0 120px';
  list.scrollLeft = 0;
  click(button('recentlyClosed.title'));
  await waitFor(() => button('recentlyClosed.reopen'));
  click(button('recentlyClosed.reopen'));
  await waitFor(() => currentTab() === 'Restored' && list.scrollLeft > 0);
  check(
    'a restored tab opens and scrolls into view from settings',
    currentTab() === 'Restored' && list.scrollLeft > 0,
  );
}

async function probeSelectDropdown() {
  const options = [
    { value: 'two', label: 'Second' },
    { value: '', label: 'None' },
    { value: 'one', label: 'First' },
  ];
  const changes = [];
  const show = (props = {}) =>
    render(
      <div style={{ overflow: 'hidden', position: 'fixed', bottom: 0 }}>
        <SelectDropdown
          id="fixture-select"
          value=""
          options={options}
          onChange={(value) => changes.push(value)}
          {...props}
        />
      </div>,
    );
  const list = () => document.querySelector('[role="listbox"]');

  show();
  const trigger = document.getElementById('fixture-select');
  trigger.focus();
  click(trigger);
  check(
    'dropdown escapes its clipping container and selects the empty-string option',
    list() &&
      !document.getElementById('root').contains(list()) &&
      list().querySelector('[aria-selected="true"]')?.textContent === 'None',
  );
  // The fixture omits app CSS, so inspect the computed placement supplied to the portal.
  const popup = list()?.closest('.mxu-overlay-surface');
  check(
    'dropdown flips above a trigger at the bottom of the viewport',
    popup &&
      parseFloat(popup.style.bottom) >= window.innerHeight - trigger.getBoundingClientRect().top,
  );
  flushSync(() => trigger.parentElement.dispatchEvent(new Event('scroll')));
  check('a delayed scroll without anchor movement leaves the dropdown open', list());
  press('ArrowDown');
  show({ options: [...options].reverse() });
  press('Enter');
  check(
    'keyboard selection follows the highlighted value across a reorder',
    changes.length === 1 && changes[0] === 'one' && !list() && document.activeElement === trigger,
  );
  click(trigger);
  click(list().querySelectorAll('[role="option"]')[2]);
  check('clicking an option selects it and closes the menu', changes[1] === 'two' && !list());
  show({ disabled: true });
  click(trigger);
  check('disabled dropdown cannot open', trigger.disabled && !list());

  show({ searchable: true });
  click(trigger);
  await waitFor(() => document.activeElement instanceof HTMLInputElement);
  const input = document.querySelector('input');
  check('searchable dropdown focuses the search input', input && document.activeElement === input);
  if (!input) return;
  const search = (query) => setInputValue(document.querySelector('input'), query);
  search('TWO');
  show({ searchable: true, options: options.map((option) => ({ ...option })) });
  check(
    'search by value survives a parent render with fresh options',
    document.activeElement === input && input.value === 'TWO' && list()?.textContent === 'Second',
  );
  search('no matches');
  press('Enter');
  check(
    'Enter with no search results keeps the menu open and does not commit',
    list() && !list().querySelector('[role="option"]') && changes.length === 2,
  );
  press('Escape');
  check(
    'Escape cancels search and restores focus without committing',
    !list() && document.activeElement === trigger && changes.length === 2,
  );
  click(trigger);
  search('one');
  show({ searchable: false });
  await waitFor(() => !list());
  click(trigger);
  check(
    'switching to plain selection clears any previous search filter',
    !document.querySelector('input') && list()?.querySelectorAll('[role="option"]').length === 3,
  );
  press('Escape');
  show({ value: 'removed' });
  click(trigger);
  check(
    'a stale value shows the placeholder without selecting or committing the first option',
    trigger.textContent === i18n.t('option.select') &&
      list() &&
      !list().querySelector('[aria-selected="true"]') &&
      changes.length === 2,
  );
  press('Enter');
  check('a stale value can be replaced using the keyboard', changes[2] === 'two' && !list());

  show({ searchable: true });
  click(trigger);
  show({ searchable: false });
  await waitFor(() => !list());
  check(
    'leaving an empty search closes the menu and restores focus',
    !list() && document.activeElement === trigger,
  );
}

async function probePushTasks() {
  const instanceId = 'push-a';
  const profile = (id) => ({ id, name: id, isRunning: false, selectedTasks: [] });
  useAppStore.setState({
    activeInstanceId: instanceId,
    instances: [profile(instanceId), profile('push-b')],
    projectInterface: { name: 'Test', controller: [], resource: [], task: [] },
    showAddTaskPanel: true,
  });
  render(
    <TooltipProvider>
      <AddTaskPanel />
    </TooltipProvider>,
  );
  const action = menuAction('specialTask.push.label');
  check(
    'push is a built-in task alongside local notification and power',
    action &&
      action.parentElement === menuAction('specialTask.notify.label')?.parentElement &&
      action.parentElement === menuAction('specialTask.power.label')?.parentElement,
  );
  click(action);
  const store = useAppStore.getState();
  const task = store.instances[0].selectedTasks[0];
  const [{ MXU_PUSH: node }] = JSON.parse(
    generateTaskPipelineOverride(task, store.projectInterface),
  );
  check(
    'push has no task options, text or credentials in its nonvisual action',
    task.taskName === MXU_PUSH_TASK_NAME &&
      node.custom_action === 'MXU_PUSH_ACTION' &&
      !node.custom_action_param &&
      !Object.keys(task.optionValues).length &&
      node.target.join() === '0,0,1,1',
  );
  const card = (id = instanceId, index = 0) =>
    render(
      <TooltipProvider>
        <TaskItem
          instanceId={id}
          task={
            useAppStore.getState().instances.find((item) => item.id === id).selectedTasks[index]
          }
        />
      </TooltipProvider>,
    );
  card();
  check(
    'web task editor keeps credentials on the desktop',
    document.body.textContent.includes(i18n.t('notifications.desktop')) &&
      !menuAction('notifications.manage'),
  );

  const requests = [];
  const replies = [];
  const history = [];
  const clearHistory = () => {
    history.length = 0;
  };
  let delayedResponse;
  let runtime = deferred();
  let delayed = deferred();
  window.__TAURI__ = {};
  mockIPC(
    (cmd, args) => {
      if (cmd === 'maa_get_all_states') return runtime.promise;
      if (cmd === 'get_run_history' && args.instanceId === instanceId) return history;
      if (cmd === 'clear_run_history' && args.instanceId === instanceId) return clearHistory();
      if (cmd === 'save_run_history' && args.instanceId === instanceId) {
        // 后端按首次写入的顺序保留记录，同一轮的最终结果原位覆盖。
        const index = history.findIndex((record) => record.id === args.record.id);
        if (args.updateOnly && index < 0) return;
        history[index < 0 ? history.length : index] = structuredClone(args.record);
      }
      if (cmd === 'read_local_file') return delayed.promise.then(() => args.filename);
      if (cmd === 'plugin:http|fetch') return requests.push(args.clientConfig);
      if (cmd === 'plugin:http|fetch_send') {
        if (delayedResponse) return delayedResponse.promise;
        if (requests[args.rid - 1].url.includes('fail.invalid')) throw new Error('private');
        return { status: 204, headers: [], url: requests[args.rid - 1].url };
      }
    },
    { shouldMockEvents: true },
  );
  try {
    card();
    click(menuAction('notifications.manage'));
    check(
      'push task opens its channel settings',
      useAppStore.getState().settingsTargetSection === 'notifications' &&
        useAppStore.getState().currentPage === 'settings',
    );
    render(<NotificationSection />);
    const delivery = () => useAppStore.getState().notificationSettings.delivery;
    const toggleSetting = (key) =>
      click(
        [...document.querySelectorAll('#section-notifications [role=switch]')].find(
          (el) => el.getAttribute('aria-label') === i18n.t('notifications.' + key),
        ),
      );
    const fieldFor = (key) =>
      [
        ...document.querySelectorAll(
          '#section-notifications input, #section-notifications textarea',
        ),
      ].find((field) => field.placeholder === i18n.t('notifications.' + key + 'Placeholder'));
    check(
      'templates and log filtering start disabled with their editors hidden',
      !fieldFor('title') &&
        !fieldFor('content') &&
        !delivery().customContent &&
        !delivery().customTitle &&
        !delivery().filterLogs &&
        !fieldFor('excludeKeywords'),
    );
    const showsTitle = (project) =>
      document
        .querySelector('#section-notifications')
        .textContent.includes(i18n.t('notifications.defaultTitle', { project }));
    flushSync(() => useAppStore.setState({ projectInterface: null }));
    check('title preview falls back to MXU before a project loads', showsTitle('MXU'));
    flushSync(() => useAppStore.setState({ projectInterface: store.projectInterface }));
    check('title preview follows the loaded project name', showsTitle('Test'));
    toggleSetting('customTitle');
    check(
      'custom title opens its own field with project and instance parameters',
      fieldFor('title')?.placeholder.includes('{project}') &&
        fieldFor('title')?.placeholder.includes('{instance}') &&
        !fieldFor('content'),
    );
    toggleSetting('customContent');
    check(
      'custom content shows a multiline template with its parameters',
      fieldFor('content')?.tagName === 'TEXTAREA' &&
        fieldFor('content').placeholder.includes('{logs}') &&
        fieldFor('content').placeholder.includes('{summary}'),
    );
    toggleSetting('customTitle');
    check(
      'title and content switches are independent',
      !fieldFor('title') && !!fieldFor('content'),
    );
    toggleSetting('customContent');
    toggleSetting('filterLogs');
    const types = document.querySelectorAll(
      '#section-notifications .option-choice-grid button[aria-pressed]',
    );
    check(
      'log filters include types and excluded keywords',
      types.length === 6 && !!fieldFor('excludeKeywords'),
    );
    click(types[0]);
    check('log types are independently selectable', delivery().logTypes.length === 5);
    toggleSetting('filterLogs');
    check('turning off filtering hides its editor', !fieldFor('excludeKeywords'));
    const editInput = (type, value) => {
      const field = document.querySelector(`#section-notifications input[type="${type}"]`);
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, value);
      flushSync(() => field.dispatchEvent(new Event('input', { bubbles: true })));
    };
    click(menuAction('notifications.add'));
    editInput('text', 'Personal');
    editInput('password', 'https://example.invalid/private');
    check(
      'channel editor has a private draft and no instance selection',
      useAppStore.getState().notificationSettings.channels.length === 0 &&
        !document.querySelector('#section-notifications').textContent.includes('push-b'),
    );
    click(menuAction('common.save'));
    click(menuAction('notifications.add'));
    editInput('text', 'Shared');
    editInput('password', 'https://fail.invalid/private');
    click(menuAction('common.save'));
    const initial = useAppStore.getState().notificationSettings;
    check(
      'adding a channel never subscribes an instance',
      initial.channels.length === 2 && !Object.keys(initial.channelIdsByInstance).length,
    );
    click(menuAction('notifications.test'));
    await waitFor(() => requests.length > 0);
    const testMessage = JSON.parse(new TextDecoder().decode(new Uint8Array(requests[0].data)));
    check(
      'saved channel test is isolated and never includes real run logs',
      testMessage.event === 'test' &&
        testMessage.title === i18n.t('notifications.testTitle', { project: 'Test' }) &&
        !testMessage.runId &&
        testMessage.content.includes(i18n.t('notifications.testBody')) &&
        !testMessage.content.includes('push-a'),
    );
    await settle();
    requests.length = 0;
    const choices = () => [
      ...document.querySelectorAll('.option-choice-grid button[aria-pressed]'),
    ];
    const selected = () =>
      choices()
        .filter((item) => item.ariaPressed === 'true')
        .map((item) => item.textContent)
        .join();
    card();
    check(
      'task card has only channel choices, no message fields or implicit selections',
      !document.querySelector('input[type=text],textarea,[role=combobox]') &&
        !document.body.textContent.includes(i18n.t('specialTask.notify.titleLabel')) &&
        document.body.textContent.includes(i18n.t('notifications.noMatch')) &&
        choices().length === 2 &&
        !selected(),
    );
    click(choices()[0]);
    click(choices()[1]);
    check(
      'one profile selects several channels without putting credentials or their IDs in the task',
      selected() === 'Personal,Shared' &&
        document.body.textContent.includes(i18n.t('notifications.matched', { count: 2 })) &&
        !JSON.stringify(useAppStore.getState().instances).includes('private') &&
        !JSON.stringify(task).includes(initial.channels[0].id),
    );
    const second = 'push-b';
    flushSync(() => {
      useAppStore.getState().addMxuSpecialTask(second, MXU_PUSH_TASK_NAME);
      useAppStore.getState().addMxuSpecialTask(instanceId, MXU_PUSH_TASK_NAME);
    });
    card(second, 0);
    check('another profile starts with no channels', !selected());
    click(choices()[0]);
    card(instanceId, 1);
    check('push tasks share only their own profile selection', selected() === 'Personal,Shared');
    card(second, 0);
    check('switching profiles restores independent choices', selected() === 'Personal');
    click(choices()[0]);
    card();
    const settings = useAppStore.getState().notificationSettings;
    check('clearing one profile does not clear another', selected() === 'Personal,Shared');
    const rich = buildPushMessage(
      { event: 'push', instanceId },
      useAppStore.getState().instances,
      'Test',
      {
        id: 'test',
        startedAt: new Date().toISOString(),
        endedAt: new Date().toISOString(),
        tasks: [],
        logs: [
          {
            type: 'focus',
            timestamp: new Date().toISOString(),
            message: 'unrendered',
            html: '<p>one<br>two</p><p><b>three</b> https://example.invalid/private</p>',
          },
        ],
      },
      i18n.t,
    );
    check(
      'push flattens formatted logs and redacts channel URLs',
      rich.content.includes('one\n    two\n    three ******') &&
        !rich.content.includes('<br>') &&
        !rich.content.includes('private'),
    );
    render(null);
    const logs = [];
    const getState = () => ({
      ...useAppStore.getState(),
      activeInstanceId: second,
      notificationSettings: settings,
      addLog: (id, log) => logs.push({ id, ...log }),
    });
    const cleanup = listenForPushTasks(getState);
    await listen('mxu-push-result-1', ({ payload }) => replies.push([1, payload]));
    await listen('mxu-push-result-2', ({ payload }) => replies.push([2, payload]));
    await Promise.all(
      [instanceId, 'push-b'].map((id, i) =>
        emit('mxu-push-requested', {
          instanceId: id,
          taskId: 100 + i,
          requestId: 1 + i,
        }),
      ),
    );
    await waitFor(() => replies.length === 2);
    cleanup();
    await settle();
    const delivered = requests.map((r) =>
      JSON.parse(new TextDecoder().decode(new Uint8Array(r.data))),
    );
    check(
      'parallel push receipts isolate filtered profiles and failed channels',
      requests.length === 2 &&
        delivered.every(
          (msg) =>
            msg.instanceId === instanceId &&
            msg.title === i18n.t('notifications.defaultTitle', { project: 'Test' }),
        ) &&
        replies.some(([id, ok]) => id === 1 && !ok) &&
        replies.some(([id, ok]) => id === 2 && ok) &&
        logs.some((log) => log.id === instanceId && log.taskId === 100 && log.type === 'error') &&
        !JSON.stringify(logs).includes('private'),
    );

    // 同一轮的每张推送卡只发送执行到该位置时的日志。首张卡可早于任务映射到达。
    requests.length = 0;
    let onState;
    const old = getState();
    let state = {
      ...old,
      projectInterface: { ...old.projectInterface, name: '   ' },
      notificationSettings: {
        ...settings,
        channelIdsByInstance: { [instanceId]: [settings.channels[0].id] },
      },
      instances: old.instances.map((i) => ({ ...i, isRunning: true })),
      maaTaskIdMapping: {},
      addLog: (id, log) => captureRunLog(id, { id: 'receipt', timestamp: new Date(), ...log }),
    };
    initRunHistoryRecorder({
      getState: () => state,
      subscribe: (fn) => {
        onState = fn;
      },
    });
    const stop = listenForPushTasks(() => state);
    onState(state, old);
    const push = async (taskId, requestId) => {
      let done = false;
      const off = await listen('mxu-push-result-' + requestId, ({ payload }) => {
        done = payload;
      });
      await emit('mxu-push-requested', { instanceId, taskId, requestId });
      await waitFor(() => done);
      off();
      return JSON.parse(new TextDecoder().decode(new Uint8Array(requests.at(-1).data)));
    };
    markRunTaskStarted(instanceId, 1, 'first-push');
    const first = await push(1, 3);
    markRunTaskFinished(instanceId, 1, 'succeeded');
    check(
      'first card sends immediately with no previous logs',
      requests.length === 1 && first.content.includes(i18n.t('logs.noLogs')),
    );
    check(
      'a blank project name falls back to MXU in the title and webhook',
      first.project === 'MXU' &&
        first.title === i18n.t('notifications.defaultTitle', { project: 'MXU' }),
    );
    const [firstCard, secondCard] = state.instances[0].selectedTasks;
    const before = { ...state };
    state.maaTaskIdMapping = {
      [instanceId]: { 1: firstCard.id, 2: 'work', 3: secondCard.id, 4: 'later' },
    };
    onState(state, before);
    const append = (id, message, type = 'info') =>
      captureRunLog(id, { id: message, message, timestamp: new Date(), type });
    markRunTaskStarted(instanceId, 2, 'work');
    append(second, 'other profile');
    append(instanceId, 'work failed', 'error');
    markRunTaskFinished(instanceId, 2, 'failed');
    await settle();
    check('logs and task failures do not send notifications', requests.length === 1);
    markRunTaskStarted(instanceId, 3, 'second-push');
    const next = await push(3, 4);
    markRunTaskFinished(instanceId, 3, 'succeeded');
    check(
      'next card sends its own progress without earlier receipts or other profiles',
      requests.length === 2 &&
        next.runId === first.runId &&
        next.content.includes('0/1') &&
        next.content.includes('work failed') &&
        !next.content.includes('other profile') &&
        !next.content.includes('first-push') &&
        !next.content.includes(i18n.t('notifications.delivered', { count: 1 })),
    );
    markRunTaskStarted(instanceId, 4, 'later');
    append(instanceId, 'after last card');
    markRunTaskFinished(instanceId, 4, 'succeeded');
    onState({ ...state, instances: old.instances }, state);
    await settle();
    check('queue completion does not resend earlier cards', requests.length === 2);

    // WebUI 短队列可能在桌面端第一次同步 isRunning 和任务映射前就执行完。
    state.instances = old.instances;
    state.maaTaskIdMapping = {};
    let callback;
    const onCallback = maaService.onCallback;
    maaService.onCallback = async (fn) => {
      callback = fn;
      return () => {};
    };
    function LogListeners() {
      useMaaCallbackLogger();
      useMaaAgentLogger();
      return null;
    }
    render(<LogListeners />);
    await settle();
    const refresh = async () => {
      const snapshot = await maaService.getAllStates();
      if (snapshot) state.restoreBackendStates(snapshot);
    };
    const unsubscribe = useAppStore.subscribe(onState);
    // 上一轮结束后发出的空闲快照，在下一轮首次任务回调之后才返回。
    const idle = refresh();
    callback('Tasker.Task.Starting', { task_id: 5, entry: 'quick' }, instanceId);
    runtime.resolve({
      instances: {
        [instanceId]: {
          is_running: false,
          task_run_state: { mappings: { 2: 'work' }, statuses: { work: 'failed' } },
        },
      },
    });
    await idle;
    runtime = deferred();
    append(instanceId, 'quick work');
    const message = 'Node.Action.Succeeded';
    // Agent 通过 Context::run_task 执行的子流水线使用独立 ID，日志仍属于任务 5。
    callback(message, { task_id: 105, focus: { [message]: './focus.txt' } }, instanceId);
    await emit('maa-agent-output', {
      instance_id: instanceId,
      stream: 'stdout',
      line: './agent.txt',
    });
    markRunTaskFinished(instanceId, 5, 'succeeded');
    markRunTaskStarted(instanceId, 6, 'quick-push', MXU_PUSH_ENTRY);
    const pendingPush = push(6, 5);
    await settle();
    check('a push waits for pending log files from the preceding task', requests.length === 2);
    delayed.resolve();
    await waitFor(() =>
      useAppStore.getState().instanceLogs[instanceId]?.some((log) => log.message === 'agent.txt'),
    );
    const quick = await pendingPush;
    check(
      'WebUI pushes keep resolved Focus and Agent logs from the preceding task',
      quick.content.includes('focus.txt') && quick.content.includes('agent.txt'),
    );
    markRunTaskFinished(instanceId, 6, 'succeeded');
    onState({ ...state, instances: [...state.instances] }, state);
    markRunTaskStarted(instanceId, 7, 'repeat-push', MXU_PUSH_ENTRY);
    const repeat = await push(7, 6);
    markRunTaskFinished(instanceId, 7, 'succeeded');
    check(
      'fast WebUI pushes capture work before desktop sync without reusing the prior run',
      quick.runId &&
        quick.runId !== first.runId &&
        repeat.runId === quick.runId &&
        [quick, repeat].every(
          (msg) =>
            msg.content.includes('1/1') &&
            msg.content.includes('quick work') &&
            !msg.content.includes('work failed') &&
            !msg.content.includes(i18n.t('notifications.delivered', { count: 1 })),
        ),
    );

    // 最后一个任务的日志仍在读取时，同一实例可以立即运行下一轮。
    delayed = deferred();
    markRunTaskStarted(instanceId, 8, 'last');
    callback(message, { task_id: 8, focus: { [message]: './last.txt' } }, instanceId);
    await emit('maa-agent-output', {
      instance_id: instanceId,
      stream: 'stdout',
      line: './end.txt',
    });
    markRunTaskFinished(instanceId, 8, 'succeeded');
    state.completeTaskRun(instanceId);
    markRunTaskStarted(instanceId, 9, 'fresh-push', MXU_PUSH_ENTRY);
    const fresh = await push(9, 7);
    check(
      'a new WebUI queue starting with a push has no logs from the previous queue',
      fresh.runId && fresh.runId !== quick.runId && fresh.content.includes(i18n.t('logs.noLogs')),
    );
    markRunTaskFinished(instanceId, 9, 'succeeded');
    const pending = refresh();
    state.completeTaskRun(instanceId);
    // 完成前取到的运行态晚于完成事件返回，不能让同一轮再次开始。
    runtime.resolve({
      instances: {
        [instanceId]: { is_running: true, task_run_state: { mappings: { 9: firstCard.id } } },
      },
    });
    await pending;
    const reopenedRun = useAppStore.getState().instances[0].isRunning;
    runtime = deferred();
    runtime.resolve({
      instances: { [instanceId]: { is_running: false }, [second]: { is_running: true } },
    });
    await refresh();
    unsubscribe();
    delayed.resolve();
    await getPendingRunSave(instanceId);
    check(
      'a late running snapshot cannot reopen a completed WebUI run or block a fresh refresh',
      !reopenedRun && useAppStore.getState().instances[1].isRunning && history.length === 3,
    );
    check(
      'history saves final Focus and Agent logs in the original run, in queue order',
      history.length === 3 &&
        history[1].id === quick.runId &&
        history[1].logs.some((log) => log.taskId === 5 && log.message === 'focus.txt') &&
        ['last.txt', 'end.txt'].every((name) =>
          history[1].logs.some((log) => log.taskId === 8 && log.message === name),
        ) &&
        history[2].id === fresh.runId &&
        !history[2].logs.some((log) => log.taskId === 8),
    );

    // 旧队列停止后网络请求仍可能返回，回执不能记到同一实例的新一轮。
    delayedResponse = deferred();
    const sent = requests.length;
    markRunTaskStarted(instanceId, 10, 'slow-push', MXU_PUSH_ENTRY);
    const late = push(10, 8);
    await waitFor(() => requests.length > sent);
    markRunTaskFinished(instanceId, 10, 'cancelled');
    state.completeTaskRun(instanceId);
    markRunTaskStarted(instanceId, 11, 'new-work');
    delayedResponse.resolve({ status: 204, headers: [], url: requests.at(-1).url });
    await late;
    append(instanceId, 'new log');
    markRunTaskFinished(instanceId, 11, 'succeeded');
    state.completeTaskRun(instanceId);
    await waitFor(() => history.length === 5);
    check(
      'a late push receipt from a stopped queue stays out of the next run',
      history[0].logs.some((log) => log.taskId === 1 && log.type === 'success') &&
        history[4].logs.some((log) => log.taskId === 11 && log.message === 'new log') &&
        !history[4].logs.some((log) => log.taskId === 10),
    );

    // 桌面队列在第一次防抖刷新之前停止，未开始的任务没有回调。
    onState({ ...state, instances: [{ ...state.instances[0], isRunning: true }] }, state);
    markRunTaskStarted(instanceId, 12, 'work');
    state.completeTaskRun(instanceId, {
      mappings: { 12: 'work', 13: firstCard.id },
      statuses: { work: 'cancelled', [firstCard.id]: 'cancelled' },
    });
    await waitFor(() => history.length === 6);
    check(
      'history saves cancelled tasks without callbacks before the first desktop refresh',
      history[5].result === 'stopped' &&
        history[5].tasks.map((item) => item.maaTaskId).join() === '12,13' &&
        history[5].tasks.every((item) => item.status === 'cancelled') &&
        history[5].tasks[1].name === firstCard.taskName,
    );

    // 上一轮仍在读取日志，下一轮的电脑操作会在任务开始时提前保存。
    delayed = deferred();
    markRunTaskStarted(instanceId, 14, 'last');
    callback(message, { task_id: 14, focus: { [message]: './previous.txt' } }, instanceId);
    markRunTaskFinished(instanceId, 14, 'succeeded');
    state.completeTaskRun(instanceId);
    callback('Tasker.Task.Starting', { task_id: 15, entry: MXU_POWER_ENTRY }, instanceId);
    await settle();
    const [early] = await loadRunHistory(instanceId);
    markRunTaskFinished(instanceId, 15, 'succeeded');
    state.completeTaskRun(instanceId);
    delayed.resolve();
    await getPendingRunSave(instanceId);
    const [latest, previous] = await loadRunHistory(instanceId);
    check(
      'power task checkpoints and final records keep the newest run first',
      early.tasks[0].maaTaskId === 15 &&
        early.tasks[0].status === 'running' &&
        latest.id === early.id &&
        latest.tasks[0].status === 'succeeded' &&
        previous.logs.some((log) => log.taskId === 14 && log.message === 'previous.txt'),
    );

    // WebUI 直接清空后端历史。两端都不能让旧日志恢复已清空的记录或删除新一轮。
    for (const client of ['WebUI', 'desktop']) {
      delayed = deferred();
      markRunTaskStarted(instanceId, 18, 'work');
      callback(message, { task_id: 18, focus: { [message]: './cleared.txt' } }, instanceId);
      markRunTaskFinished(instanceId, 18, 'succeeded');
      state.completeTaskRun(instanceId);
      await settle();
      const cleared = client === 'WebUI' ? clearHistory() : clearRunHistory(instanceId);
      await settle();
      markRunTaskStarted(instanceId, 19, 'next');
      markRunTaskFinished(instanceId, 19, 'succeeded');
      state.completeTaskRun(instanceId);
      delayed.resolve();
      await Promise.all([cleared, getPendingRunSave(instanceId)]);
      check(
        `${client} history clear discards pending logs and keeps the next run`,
        history.length === 1 && history[0].tasks[0].maaTaskId === 19,
      );
    }

    // WebUI 拿不到渠道映射。重开后由桌面端用原有的私有设置恢复选中项。
    const { captureConfigForDraft } = await import('@/stores/appStore');
    const notifications = saveNotificationSettings(settings, 'Test');
    const snapshot = captureConfigForDraft();
    const [closed, other] = snapshot.instances;
    const withClosed = {
      ...snapshot,
      instances: [other],
      recentlyClosed: [{ ...closed, closedAt: Date.now() }],
    };
    // WebUI 已恢复并执行队列，桌面端仍只有最近关闭的配置。
    store.importConfig({
      ...withClosed,
      settings: {
        ...snapshot.settings,
        notifications: saveNotificationSettings(state.notificationSettings, 'Test'),
      },
    });
    state = useAppStore.getState();
    const beforeRestore = requests.length;
    callback('Tasker.Task.Starting', { task_id: 16, entry: 'work' }, instanceId);
    callback(message, { task_id: 16, focus: { [message]: 'restored-focus' } }, instanceId);
    callback('Tasker.Task.Succeeded', { task_id: 16, entry: 'work' }, instanceId);
    onState({ ...state, instances: [...state.instances] }, state);
    callback('Tasker.Task.Starting', { task_id: 17, entry: MXU_PUSH_ENTRY }, instanceId);
    const restoredPush = await push(17, 9);
    check(
      'WebUI pushes include task logs before the restored profile syncs to desktop',
      requests.length === beforeRestore + 1 &&
        restoredPush.instanceId === closed.id &&
        restoredPush.instance === closed.name &&
        restoredPush.content.includes('1/1') &&
        restoredPush.content.includes('restored-focus'),
    );
    callback('Tasker.Task.Succeeded', { task_id: 17, entry: MXU_PUSH_ENTRY }, instanceId);
    state.completeTaskRun(instanceId);
    render(null);
    maaService.onCallback = onCallback;
    stop();

    const channels = notifications.channels.map((channel, i) => ({
      ...channel,
      instanceIds: i === 0 ? [closed.id] : null,
    }));
    store.importConfig({
      ...withClosed,
      settings: { ...snapshot.settings, notifications: { enabled: true, channels } },
    });
    card(store.reopenRecentlyClosed(closed.id));
    check(
      'channels without profile selections remain available and unselected',
      choices().length === 2 && !selected(),
    );
    delete window.__TAURI__;
    store.importConfig(snapshot);
    const teardown = deferred();
    const destroy = maaService.destroyInstance;
    const closing = [];
    maaService.destroyInstance = (id) => {
      closing.push(id);
      return teardown.promise;
    };
    try {
      store.startTabCloseAnimation(closed.id);
      store.startTabCloseAnimation(closed.id);
      await waitFor(() => closing.length);
      check(
        'WebUI cannot publish or reopen a tab while its runtime is being destroyed',
        closing.join() === closed.id &&
          useAppStore.getState().closingTabIds.includes(closed.id) &&
          !captureConfigForDraft().recentlyClosed.some((item) => item.id === closed.id) &&
          store.reopenRecentlyClosed(closed.id) === null,
      );
    } finally {
      teardown.resolve();
      maaService.destroyInstance = destroy;
    }
    await waitFor(() => !useAppStore.getState().closingTabIds.includes(closed.id));
    const restoredId = store.reopenRecentlyClosed(closed.id);
    const reopened = captureConfigForDraft();
    check(
      'reopening a WebUI tab keeps channel settings private',
      restoredId === closed.id &&
        !reopened.settings.notifications &&
        !useAppStore.getState().notificationSettings.channels.length &&
        !JSON.stringify(reopened).includes(settings.channels[0].id),
    );
    window.__TAURI__ = {};
    store.importConfig({ ...reopened, settings: { ...reopened.settings, notifications } });
    card(restoredId);
    check('a tab reopened in WebUI retains its desktop channels', selected() === 'Personal,Shared');
    card(other.id);
    check('reopening in WebUI does not select channels for a different profile', !selected());
  } finally {
    delete window.__TAURI__;
    clearMocks();
  }
}

function probeSettingsModals() {
  const dialog = () => document.querySelector('body > div > [role="dialog"][aria-modal="true"]');
  let closed = 0;
  const onClose = () => closed++;
  render(<CustomAccentModal isOpen editingAccent={null} onClose={onClose} onSave={() => {}} />);
  check(
    'accent modal escapes the page and focuses the name',
    dialog()?.querySelector('input') === document.activeElement,
  );
  const picker = button('settings.accentMainColor');
  picker.focus();
  click(picker);
  const palette = document.getElementById(picker.getAttribute('aria-controls'));
  const channels = palette?.querySelectorAll('input[type="number"]');
  check(
    'the color picker stays inside the focus trap and exposes three labelled channels',
    palette &&
      dialog().contains(palette) &&
      channels.length === 3 &&
      [...channels].every((field) => field.labels.length === 1),
  );
  const red = channels[0];
  red.focus();
  const initial = red.value;
  setInputValue(red, '');
  flushSync(() => red.blur());
  check('an empty channel restores its last committed value on blur', red.value === initial);
  red.focus();
  escape();
  check(
    'Escape closes only the picker and restores its trigger',
    !palette.isConnected && document.activeElement === picker && closed === 0,
  );
  const name = dialog().querySelector('input');
  setInputValue(name, '');
  click(menuAction('common.save'));
  check(
    'an empty accent name keeps the editor open and links the error to the field',
    closed === 0 &&
      name.getAttribute('aria-invalid') === 'true' &&
      document.getElementById(name.getAttribute('aria-describedby'))?.textContent ===
        i18n.t('settings.customAccentNameRequired'),
  );
  escape();
  check('Escape closes the accent modal', closed === 1);
  render(<ExportLogsModal show status="exporting" onClose={onClose} />);
  escape();
  check(
    'exporting logs keeps the modal open and focused',
    dialog() === document.activeElement && closed === 1,
  );
  render(<ExportLogsModal show status="success" onClose={onClose} />);
  escape();
  check('Escape closes the completed export', closed === 2);
}

function probeAppearance() {
  render(null);
  useAppStore.setState({ backgroundImage: 'fixture.png', accentColor: 'pearl', skinId: 'default' });
  useAppStore.getState().addCustomAccent({
    id: 'test',
    name: 'custom-test',
    label: { 'en-US': 'Snow' },
    colors: { default: '#ffffff', hover: '#eeeeee', light: '#ffffff', lightDark: '#222222' },
  });
  let edited;
  render(
    <AppearanceSection
      onOpenEditAccentModal={(accent) => {
        edited = accent.id;
      }}
    />,
  );
  const edit = button('settings.editCustomAccent');
  edit.focus();
  press('Enter');
  click(edit);
  check(
    'keyboard editing a custom accent leaves the selected preset unchanged',
    edited === 'test' && useAppStore.getState().accentColor === 'pearl',
  );
  const swatch = document.querySelector('button[title="Snow"]');
  click(swatch);
  check(
    'the selected custom accent is marked independently of its color',
    swatch.ariaPressed === 'true' &&
      swatch.querySelector('svg') &&
      useAppStore.getState().accentColor === 'custom-test',
  );
  const slider = document.querySelector('input[type="range"]');
  setInputValue(slider, '64');
  check(
    'the background slider has a label and reports the applied percentage',
    slider.labels.length === 1 &&
      slider.ariaValueText === '64%' &&
      useAppStore.getState().backgroundOpacity === 64,
  );
}

probe()
  .then(probeProjectConnections)
  .then(probeDashboardQueue)
  .then(probePageNavigation)
  .then(probeSelectDropdown)
  .then(probeSettingsModals)
  .then(probeClipboardTaskImport)
  .then(probePushTasks)
  .then(probeAppearance)
  .catch((error) => results.push({ name: String(error.stack || error), passed: false }))
  .finally(() => {
    root.unmount();
    document.getElementById('result').textContent = btoa(JSON.stringify(results));
  });
