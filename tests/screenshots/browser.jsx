import React from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { DashboardView } from '@/components/DashboardView';
import { ConnectionPanel } from '@/components/ConnectionPanel';
import { ScreenshotPanel } from '@/components/ScreenshotPanel';
import { Toolbar } from '@/components/Toolbar';
import { autoReconnectAttempted } from '@/components/connection/callbackCache';
import { useAppStore } from '@/stores/appStore';
import { maaService } from '@/services/maaService';
import { taskStartService } from '@/services/taskStartService';
import { pretaskName } from '@/types/pretasks';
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

async function probeLocalConnectionPanel() {
  const instance = 'child-desktop-fixture';
  const other = 'child-desktop-fixture-other';
  let reply = deferred();
  let callback;
  let requests = 0;
  let resourceLoads = 0;
  Object.assign(maaService, {
    onCallback: async (listener) => {
      callback = listener;
      return () => {};
    },
    getVersion: async () => 'v6.1.0-beta.1',
    createInstance: async () => {},
    destroyInstance: async () => {},
    connectController: async () => {
      requests++;
      return reply.promise;
    },
    loadResource: async () => {
      resourceLoads++;
      callback?.('Resource.Loading.Succeeded', { res_id: 300 });
      return [300];
    },
  });
  autoReconnectAttempted.add(instance);
  useAppStore.setState({
    activeInstanceId: instance,
    localControllerAccess: true,
    maaVersion: 'v6.1.0-beta.1',
    projectInterface: {
      name: 'Child desktop fixture',
      controller: [{ name: 'desktop', type: 'Win32' }],
      resource: [{ name: 'RDP resources', path: ['./resources'] }],
      task: [],
    },
    selectedController: { [instance]: 'desktop', [other]: 'desktop' },
    selectedResource: { [instance]: 'RDP resources' },
    instances: [
      {
        id: instance,
        name: 'child desktop',
        selectedTasks: [],
        savedDevice: { localConnection: { type: 'Win32ChildSession' } },
      },
      { id: other, name: 'other', selectedTasks: [] },
    ],
    instanceConnectionStatus: {},
    instanceResourceLoaded: {},
  });
  render(<ConnectionPanel />);
  await waitFor(() => button('controller.connect') && !button('controller.connect').disabled);
  button('controller.connect')?.click();
  await waitFor(() => requests === 1);
  check('child desktop request begins in the first panel', requests === 1);
  render(null);
  render(<ConnectionPanel />);
  await waitFor(() => button('common.cancel'));
  check(
    'remounted panel remains cancellable while waiting for Windows',
    button('common.cancel') && !button('common.cancel').disabled,
  );

  callback?.('Controller.Action.Succeeded', { ctrl_id: 201 });
  reply.resolve(201);
  await waitFor(() => button('controller.disconnect') && !button('controller.disconnect').disabled);
  check(
    'remounted panel exits Connecting on success',
    button('controller.disconnect') && !button('controller.disconnect').disabled,
  );

  useAppStore.getState().setInstanceResourceLoaded(instance, true);
  await settle();
  button('controller.disconnect')?.click();
  await waitFor(() => button('controller.connect') && !button('controller.connect').disabled);
  const selectResource = () =>
    [...document.querySelectorAll('button')].find(
      (el) => el.textContent.trim() === 'RDP resources',
    );
  selectResource()?.click();
  await settle();
  [...document.querySelectorAll('button')]
    .find((el) => el.textContent.trim() === 'RDP resources' && el !== selectResource())
    ?.click();
  await waitFor(() => resourceLoads === 1);
  check('resource can be loaded again after destroying the local connection', resourceLoads === 1);

  reply = deferred();
  button('controller.connect')?.click();
  await waitFor(() => requests === 2);
  useAppStore.setState({ activeInstanceId: other });
  await settle();
  callback?.('Controller.Action.Failed', { ctrl_id: 202 });
  reply.resolve(202);
  await waitFor(() => useAppStore.getState().instanceConnectionStatus[instance] === 'Disconnected');
  useAppStore.setState({ activeInstanceId: instance });
  await waitFor(() => button('controller.connect') && !button('controller.connect').disabled);
  check(
    'returning to the tab after a failed handshake enables retry',
    button('controller.connect') && !button('controller.connect').disabled,
  );

  const preparation = { name: 'prepare', exec: 'prepare-on-host.exe' };
  const pipeline = {
    Launch: {
      action: 'StartApp',
      package: '"C:\\Program Files\\Example\\Example.exe" --windowed',
      next: ['Exit'],
    },
    Exit: { action: 'StopApp', package: 'Example.exe' },
  };
  const task = {
    name: 'launch',
    entry: 'Launch',
    controller: ['desktop'],
    pipeline_override: pipeline,
  };
  const instanceSetup = {
    id: instance,
    name: 'child desktop',
    isRunning: false,
    savedDevice: { localConnection: { type: 'Win32ChildSession' } },
    selectedTasks: [
      {
        id: 'host-preparation',
        enabled: true,
        taskName: pretaskName(preparation),
        optionValues: {},
      },
      { id: 'launch-task', enabled: true, taskName: task.name, optionValues: {} },
    ],
    preActions: [{ id: 'host-action', enabled: true, program: 'action-on-host.exe', args: '' }],
  };
  const operations = [];
  let stateConnected = true;
  let connId = 203;
  Object.assign(maaService, {
    setPreActionStop: async () => {},
    runPretask: async (_id, exec) => {
      operations.push(`pretask:${exec}`);
      return 0;
    },
    runAction: async (_id, exec) => {
      operations.push(`preaction:${exec}`);
      return 0;
    },
    getInstanceState: async () => ({
      connectionStatus: stateConnected ? 'Connected' : 'Disconnected',
      resourceLoaded: true,
    }),
    connectController: async (_id, config) => {
      operations.push(`connect:${config.type}`);
      stateConnected = true;
      callback('Controller.Action.Succeeded', { ctrl_id: connId++ });
      return connId - 1;
    },
    startTasks: async (_id, configs) => {
      operations.push('submit');
      check(
        `${operations.includes('connect:Win32ChildSession') ? 'reconnected' : 'reused'} child desktop receives the exact StartApp and StopApp pipeline`,
        configs.length === 1 &&
          configs[0].entry === 'Launch' &&
          JSON.stringify(JSON.parse(configs[0].pipeline_override)) === JSON.stringify([pipeline]),
      );
      return [42];
    },
  });
  useAppStore.setState((state) => ({
    instances: [instanceSetup],
    instanceConnectionStatus: { [instance]: 'Connected' },
    instanceResourceLoaded: { [instance]: true },
    projectInterface: { ...state.projectInterface, pretask: [preparation], task: [task] },
  }));
  render(<Toolbar showAddPanel={false} onToggleAddPanel={() => {}} />);
  await settle();
  const start = async () => taskStartService.start(useAppStore.getState().instances[0]);
  check(
    'host preparation runs before submitting to the existing child desktop',
    (await start()) &&
      operations.join() === 'pretask:prepare-on-host.exe,preaction:action-on-host.exe,submit',
  );

  operations.length = 0;
  stateConnected = false;
  useAppStore.setState({ instances: [instanceSetup] });
  await settle();
  check(
    'a genuinely disconnected child desktop reconnects before task submission',
    (await start()) &&
      operations.join() ===
        'pretask:prepare-on-host.exe,preaction:action-on-host.exe,connect:Win32ChildSession,submit',
  );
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
  render(<DashboardView />);
  await settle();
  check(
    'an incompatible checked task cannot enable dashboard Start',
    !button('taskList.startTasks'),
  );
  useAppStore.getState().updateInstance(instanceId, { selectedTasks: [incompatible, once] });
  await settle();
  const start = button('taskList.startTasks');
  check('a compatible run-once task enables dashboard Start', start && !start.disabled);
  start?.click();
  await waitFor(() => submitted);
  check(
    'dashboard submits only the compatible run-once entry for the saved controller',
    submitted?.length === 1 && submitted[0].selected_task_id === 'once',
  );
}

probe()
  .then(probeLocalConnectionPanel)
  .then(probeDashboardQueue)
  .catch((error) => results.push({ name: String(error.stack || error), passed: false }))
  .finally(() => {
    root.unmount();
    document.getElementById('result').textContent = btoa(JSON.stringify(results));
  });
