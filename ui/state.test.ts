import { describe, expect, it } from 'vitest';
import { defaults, type DeviceId } from '../src/index';
import {
  addPreset,
  addWirelessAp,
  cancelLink,
  completeLink,
  freePorts,
  initialState,
  moveDevice,
  placePreset,
  removeDevice,
  removeLink,
  removeWirelessAp,
  setDhcpScope,
  setIspHandoff,
  setLinkUp,
  setPortAcceptable,
  setPortIngressFiltering,
  setPvid,
  setRadioChannel,
  setRouterIfaceVlan,
  setRouterPortCount,
  setStpOn,
  setStpPriority,
  setSwitchPortCount,
  setUntaggedVlans,
  setWireless,
  setWirelessAp,
  addFirewallRule,
  removeFirewallRule,
  setFirewallRule,
  setNatOn,
  startLink,
  type EditorState,
} from './state';
import { portOccupied } from './state';
import { exportSandbox, importSandbox } from './jsonio';

function placed(
  state: EditorState,
  presetId: string,
  times = 1,
): { state: EditorState; ids: DeviceId[] } {
  let next = state;
  const ids: DeviceId[] = [];
  for (let i = 0; i < times; i++) {
    next = addPreset(next, presetId);
    ids.push(next.topology.devices[next.topology.devices.length - 1]!.id);
  }
  return { state: next, ids };
}

describe('editor state', () => {
  it('addPreset places a preset box with a unique id and selects it', () => {
    let state = initialState;
    state = addPreset(state, 'host');
    state = addPreset(state, 'host');
    expect(state.topology.devices).toHaveLength(2);
    const [first, second] = state.topology.devices;
    expect(first?.id).not.toBe(second?.id);
    expect(state.selected).toBe(second?.id ?? null);
  });

  it('a dhcp-server chassis IP tracks the server count, not the global seq (#92)', () => {
    let state = initialState;
    state = addPreset(state, 'host');
    state = addPreset(state, 'host');
    state = addPreset(state, 'host');
    state = addPreset(state, 'dhcp-server');
    const server = state.topology.devices[state.topology.devices.length - 1]!;
    // Three unrelated placements must not push the first server off .2:
    // the derivation is keyed to the server ordinal, the issue's named
    // root cause, not the global placement seq.
    expect(server.ip).toBe('192.168.10.2');
  });

  it('a dhcp-server chassis IP never reuses a live ordinal after a delete (#92)', () => {
    let state = initialState;
    state = addPreset(state, 'dhcp-server');
    state = addPreset(state, 'dhcp-server');
    const [first, second] = state.topology.devices.slice(-2).map((d) => d.id);
    expect(state.topology.devices.at(-1)?.ip).toBe('192.168.10.3');
    state = removeDevice(state, first!);
    state = addPreset(state, 'dhcp-server');
    const third = state.topology.devices.at(-1)!;
    // The surviving server holds .3 (ordinal 2); deleting the first
    // server freed ordinal 1, and the lowest-free scan takes it - never
    // the live .3.
    expect(third.ip).toBe('192.168.10.2');
    expect(second).toBeDefined();
  });

  it('the 154th dhcp-server hits the exhaustion notice with no derived IP (#92)', () => {
    let state = initialState;
    for (let i = 0; i < 153; i++) state = addPreset(state, 'dhcp-server');
    state = addPreset(state, 'dhcp-server');
    const last = state.topology.devices.at(-1)!;
    expect(state.notice).toMatch(/exhausted/i);
    expect(last.ip).toBeUndefined();
    // The 153 placed servers all hold valid, distinct addresses.
    const servers = state.topology.devices.slice(0, -1);
    expect(new Set(servers.map((d) => d.ip)).size).toBe(153);
  });

  it('links two placed boxes without hand-editing JSON', () => {
    let state = initialState;
    const placed2 = placed(state, 'host', 2);
    state = placed2.state;
    const [a, b] = placed2.ids;
    state = startLink(state, a!, '1');
    expect(state.pendingLink?.device).toBe(a);
    state = completeLink(state, b!, '1');
    expect(state.topology.links).toHaveLength(1);
    expect(state.topology.links[0]?.a.device).toBe(a);
    expect(state.topology.links[0]?.b.device).toBe(b);
    expect(state.pendingLink).toBeNull();
  });

  it('running out of ports is a notice, not a link and not a crash', () => {
    let state = initialState;
    const placed2 = placed(state, 'host', 2);
    state = placed2.state;
    const [a, b] = placed2.ids;
    state = startLink(state, a!, '1');
    state = completeLink(state, b!, '1');
    const placed3 = placed(state, 'host');
    state = placed3.state;
    const [c] = placed3.ids;
    state = startLink(state, c!, '1');
    // a and b each have their only port consumed
    state = completeLink(state, a!, '1');
    expect(state.topology.links).toHaveLength(1);
    expect(state.notice).toMatch(/occupied|no free port/i);
  });

  it('cancelLink clears a pending link', () => {
    let state = initialState;
    const placed1 = placed(state, 'host');
    state = placed1.state;
    const [a] = placed1.ids;
    state = startLink(state, a!, '1');
    state = cancelLink(state);
    expect(state.pendingLink).toBeNull();
  });

  it('setIspHandoff switches mode and clears or sets the VLAN tag (#68)', () => {
    let state = addPreset(initialState, 'modem');
    const modem = state.topology.devices[0]!.id;
    const isp = (s: EditorState) => {
      const chassis = s.topology.devices.find((d) => d.id === modem)!;
      const fn = chassis.functions.find((f) => f.kind === 'isp-handoff')!;
      if (fn.kind !== 'isp-handoff') throw new Error('expected isp-handoff');
      return fn;
    };
    // The preset ships pppoe + tag 500.
    expect(isp(state).mode).toBe('pppoe');
    expect(isp(state).vlanTag).toBe(500);
    // A mode-only patch keeps the tag.
    state = setIspHandoff(state, modem, { mode: 'dhcp' });
    expect(isp(state).mode).toBe('dhcp');
    expect(isp(state).vlanTag).toBe(500);
    // An explicit undefined clears the tag - no-tag handoff.
    state = setIspHandoff(state, modem, { vlanTag: undefined });
    expect(isp(state).mode).toBe('dhcp');
    expect(isp(state).vlanTag).toBeUndefined();
    // Setting a tag on a tag-less handoff works.
    state = setIspHandoff(state, modem, { vlanTag: 500 });
    expect(isp(state).vlanTag).toBe(500);
    // And the third mode.
    state = setIspHandoff(state, modem, { mode: 'static' });
    expect(isp(state).mode).toBe('static');
  });

  it('setIspHandoff rejects an invalid mode and preserves state (#68 review)', () => {
    let state = addPreset(initialState, 'modem');
    const modem = state.topology.devices[0]!.id;
    state = setIspHandoff(state, modem, {
      mode: 'nope' as 'pppoe',
    });
    expect(state.notice).toMatch(/invalid/i);
    const chassis = state.topology.devices.find((d) => d.id === modem)!;
    const fn = chassis.functions.find((f) => f.kind === 'isp-handoff')!;
    if (fn.kind !== 'isp-handoff') throw new Error('expected isp-handoff');
    // Rejected patch: mode stays the shipped pppoe.
    expect(fn.mode).toBe('pppoe');
    expect(fn.vlanTag).toBe(500);
  });
  it('setPvid writes ingress only — untaggedVlans is untouched (ADR 0008)', () => {
    let state = initialState;
    const placedSw = placed(state, 'switch');
    state = placedSw.state;
    const [sw] = placedSw.ids;
    state = setPvid(state, sw!, '1', 7);
    const chassis = state.topology.devices.find((d) => d.id === sw)!;
    const bridge = chassis.functions.find((fn) => fn.kind === 'bridging')!;
    if (bridge.kind !== 'bridging') throw new Error('expected bridging');
    const member = bridge.members.find((m) => m.port === '1')!;
    expect(member.pvid).toBe(7);
    expect([...member.untaggedVlans]).toEqual([1]);
  });

  it('setPvid reaches a port living only in a second bridging function (#89)', () => {
    let state = initialState;
    const placedSw = placed(state, 'switch');
    state = placedSw.state;
    const [sw] = placedSw.ids;
    const chassis = state.topology.devices.find((d) => d.id === sw)!;
    const br = chassis.functions.find((fn) => fn.kind === 'bridging')!;
    if (br.kind !== 'bridging') throw new Error('expected bridging');
    const secondBridge = {
      ...br,
      id: 'br2',
      members: br.members.filter((m) => m.port === '3'),
    };
    br.members = br.members.filter((m) => m.port !== '3');
    chassis.functions = [...chassis.functions, secondBridge];
    state = setPvid(state, sw!, '3', 42);
    // The update is immutable - re-read the chassis from the NEW state.
    const updated = state.topology.devices.find((d) => d.id === sw)!;
    const br2 = updated.functions.find((fn) => fn.id === 'br2')!;
    if (br2.kind !== 'bridging') throw new Error('expected bridging');
    expect(br2.members.find((m) => m.port === '3')!.pvid).toBe(42);
  });

  it('setUntaggedVlans writes egress only — pvid is untouched (ADR 0008)', () => {
    let state = initialState;
    const placedSw = placed(state, 'switch');
    state = placedSw.state;
    const [sw] = placedSw.ids;
    state = setUntaggedVlans(state, sw!, '1', []);
    const chassis = state.topology.devices.find((d) => d.id === sw)!;
    const bridge = chassis.functions.find((fn) => fn.kind === 'bridging')!;
    if (bridge.kind !== 'bridging') throw new Error('expected bridging');
    const member = bridge.members.find((m) => m.port === '1')!;
    expect([...member.untaggedVlans]).toEqual([]);
    expect(member.pvid).toBe(1);
  });

  it('removeDevice drops the attached links', () => {
    let state = initialState;
    const placed2 = placed(state, 'host', 2);
    state = placed2.state;
    const [a, b] = placed2.ids;
    state = startLink(state, a!, '1');
    state = completeLink(state, b!, '1');
    state = removeDevice(state, a!);
    expect(state.topology.devices).toHaveLength(1);
    expect(state.topology.links).toHaveLength(0);
  });

  it('removeDevice drops the layout entry and does not auto-fill holes (#104)', () => {
    let state = initialState;
    const placed2 = placed(state, 'host', 2);
    state = placed2.state;
    const [a, b] = placed2.ids;
    state = {
      ...state,
      layout: { [a!]: { x: 1, y: 2 }, [b!]: { x: 3, y: 4 } },
    };
    state = removeDevice(state, a!);
    expect(state.layout).toEqual({ [b!]: { x: 3, y: 4 } });
  });

  it('addPreset does not write autoPlace into layout (#104)', () => {
    const state = addPreset(initialState, 'host');
    expect(state.layout).toBeNull();
  });

  it('placePreset writes chassis and a layout point (#106)', () => {
    const state = placePreset(initialState, 'host', { x: 40, y: 80 });
    const id = state.topology.devices[0]!.id;
    expect(state.layout).toEqual({ [id]: { x: 40, y: 80 } });
  });

  it('moveDevice updates layout only (#106)', () => {
    let state = placePreset(initialState, 'host', { x: 0, y: 0 });
    const before = state.topology;
    const id = state.topology.devices[0]!.id;
    state = moveDevice(state, id, { x: 99, y: 7 });
    expect(state.topology).toBe(before);
    expect(state.layout).toEqual({ [id]: { x: 99, y: 7 } });
  });

  it('canvas port-port click uses the same link helpers as inspector Start-link (#106)', () => {
    let canvas = initialState;
    canvas = addPreset(canvas, 'host');
    canvas = addPreset(canvas, 'host');
    const [a, b] = canvas.topology.devices.map((d) => d.id);
    canvas = startLink(canvas, a!, '1');
    canvas = completeLink(canvas, b!, '1');
    let inspector = initialState;
    inspector = addPreset(inspector, 'host');
    inspector = addPreset(inspector, 'host');
    inspector = startLink(inspector, a!, '1');
    inspector = completeLink(inspector, b!, '1');
    expect(canvas.topology.links).toEqual(inspector.topology.links);
  });

  it('completeLink on the same port as pending does not add a self-link (#106)', () => {
    let state = initialState;
    state = addPreset(state, 'host');
    const id = state.topology.devices[0]!.id;
    state = startLink(state, id, '1');
    state = completeLink(state, id, '1');
    expect(state.topology.links).toHaveLength(0);
    expect(state.pendingLink).toEqual({ device: id, port: '1' });
  });

  it('first cable can be router wan to modem 1', () => {
    let state = initialState;
    state = addPreset(state, 'router');
    state = addPreset(state, 'modem');
    const [rtr, ont] = state.topology.devices.map((d) => d.id);
    state = startLink(state, rtr!, 'wan');
    expect(state.pendingLink).toEqual({ device: rtr, port: 'wan' });
    state = completeLink(state, ont!, '1');
    expect(state.topology.links).toHaveLength(1);
    expect(state.topology.links[0]?.a.port).toBe('wan');
    expect(state.topology.links[0]?.b.port).toBe('1');
    const routing = state.topology.devices
      .find((d) => d.id === rtr)
      ?.functions.find((fn) => fn.kind === 'routing');
    expect(routing && routing.kind === 'routing' ? routing.ifaces[0]?.id : null).toBe(
      'lan-svi',
    );
  });

  it('occupied ports cannot be chosen', () => {
    let state = initialState;
    state = addPreset(state, 'router');
    state = addPreset(state, 'modem');
    const [rtr, ont] = state.topology.devices.map((d) => d.id);
    state = startLink(state, rtr!, 'wan');
    state = completeLink(state, ont!, '1');
    state = startLink(state, rtr!, 'wan');
    expect(state.pendingLink).toBeNull();
    expect(state.notice).toMatch(/occupied|in use|no free/i);
  });

  it('setRouterIfaceVlan writes WAN vlan without touching PVID', () => {
    let state = initialState;
    state = addPreset(state, 'router');
    const [rtr] = state.topology.devices.map((d) => d.id);
    state = setRouterIfaceVlan(state, rtr!, 'wan', undefined);
    const routing = state.topology.devices
      .find((d) => d.id === rtr)
      ?.functions.find((fn) => fn.kind === 'routing');
    const wan =
      routing && routing.kind === 'routing'
        ? routing.ifaces.find((iface) => iface.id === 'wan')
        : undefined;
    expect(wan?.vlan).toBeUndefined();
    state = setRouterIfaceVlan(state, rtr!, 'wan', 500);
    const again = state.topology.devices
      .find((d) => d.id === rtr)
      ?.functions.find((fn) => fn.kind === 'routing');
    const wan500 =
      again && again.kind === 'routing'
        ? again.ifaces.find((iface) => iface.id === 'wan')
        : undefined;
    expect(wan500?.vlan).toBe(500);
  });

  it('setDhcpScope patches only the named scope and preserves siblings', () => {
    let state = addPreset(initialState, 'dhcp-server');
    const [srv] = state.topology.devices.map((d) => d.id);
    state = setDhcpScope(state, srv!, 0, { poolStart: '192.168.10.50' });
    const server = state.topology.devices
      .find((d) => d.id === srv)
      ?.functions.find((fn) => fn.kind === 'dhcp-server');
    const scope = server && server.kind === 'dhcp-server' ? server.scopes[0] : undefined;
    expect(scope?.poolStart).toBe('192.168.10.50');
    // Untouched siblings-in-scope:
    expect(scope?.poolEnd).toBe('192.168.10.199');
    expect(scope?.gateway).toBe('192.168.10.1');
    expect(scope?.resolver).toBe('192.168.10.1');
    expect(scope?.vlan).toBe(10);
  });

  it('setDhcpScope rejects a vlan outside 1..4094 and an empty address', () => {
    let state = addPreset(initialState, 'dhcp-server');
    const [srv] = state.topology.devices.map((d) => d.id);
    const badVlan = setDhcpScope(state, srv!, 0, { vlan: 5000 });
    expect(badVlan.topology.devices[0]).toBe(state.topology.devices[0]);
    expect(badVlan.notice).toMatch(/invalid/i);
    const badVlan0 = setDhcpScope(state, srv!, 0, { vlan: 0 });
    expect(badVlan0.notice).toMatch(/invalid/i);
    const emptyAddr = setDhcpScope(state, srv!, 0, { gateway: '  ' });
    expect(emptyAddr.notice).toMatch(/invalid/i);
  });

  it('setDhcpScope moves the service VLAN with the scope vlan - never a silent disable (#84)', () => {
    let state = addPreset(initialState, 'dhcp-server');
    const [srv] = state.topology.devices.map((d) => d.id);
    state = setDhcpScope(state, srv!, 0, { vlan: 20 });
    const chassis = state.topology.devices.find((d) => d.id === srv);
    // The scope and the chassis addressing VLAN move together: the engine
    // answer gates on chassis.vlan (src/dhcp.ts), so a scope vlan that has
    // drifted from it can never answer - the sync removes the trap.
    expect(chassis?.vlan).toBe(20);
    const server = chassis?.functions.find((fn) => fn.kind === 'dhcp-server');
    const scope = server && server.kind === 'dhcp-server' ? server.scopes[0] : undefined;
    expect(scope?.vlan).toBe(20);
  });

  it('setDhcpScope preserves the chassis vlan when the patch has no vlan', () => {
    let state = addPreset(initialState, 'dhcp-server');
    const [srv] = state.topology.devices.map((d) => d.id);
    state = setDhcpScope(state, srv!, 0, { poolEnd: '192.168.10.150' });
    const chassis = state.topology.devices.find((d) => d.id === srv);
    expect(chassis?.vlan).toBe(10);
  });

  it('setStpPriority writes the stp function on that chassis only (#69)', () => {
    let state = addPreset(initialState, 'switch');
    const [sw] = state.topology.devices.map((d) => d.id);
    state = setStpPriority(state, sw!, 4096);
    const chassis = state.topology.devices.find((d) => d.id === sw);
    const stp = chassis?.functions.find((fn) => fn.kind === 'stp');
    expect(stp && stp.kind === 'stp' ? stp.priority : undefined).toBe(4096);
    // A chassis with no stp function is left bare - the setter is a no-op
    // there, never inventing a function (#67).
    state = addPreset(state, 'unmanaged-switch');
    const [usw] = state.topology.devices.map((d) => d.id).slice(-1);
    const before = JSON.stringify(state.topology.devices.find((d) => d.id === usw));
    const after = setStpPriority(state, usw!, 4096);
    expect(
      JSON.stringify(after.topology.devices.find((d) => d.id === usw)),
    ).toBe(before);
  });

  it('setStpPriority accepts 0 (the root-guaranteeing legal value) and rejects non-4096 multiples (#69)', () => {
    let state = addPreset(initialState, 'switch');
    const [sw] = state.topology.devices.map((d) => d.id);
    // 0 is a legal 802.1D bridge priority - the top-4-bits field starts at
    // zero, and 0 guarantees root. The first implementation rejected it.
    state = setStpPriority(state, sw!, 0);
    const chassis = state.topology.devices.find((d) => d.id === sw);
    const stp = chassis?.functions.find((fn) => fn.kind === 'stp');
    expect(stp && stp.kind === 'stp' ? stp.priority : undefined).toBe(0);
    // Non-multiples of 4096 are not bridge ids - the priority occupies the
    // high bits; the input's step=4096 and the setter must agree.
    const odd = setStpPriority(state, sw!, 32767);
    expect(odd.notice).toMatch(/steps of 4096/);
    const overRange = setStpPriority(state, sw!, 65536);
    expect(overRange.notice).toMatch(/0\.\.61440/);
  });

  it('setPortAcceptable writes the admission rule on the bridge port (#69)', () => {
    let state = addPreset(initialState, 'switch');
    const [sw] = state.topology.devices.map((d) => d.id);
    state = setPortAcceptable(state, sw!, '1', 'tagged-only');
    const chassis = state.topology.devices.find((d) => d.id === sw);
    const bridge = chassis?.functions.find((fn) => fn.kind === 'bridging');
    const member =
      bridge && bridge.kind === 'bridging'
        ? bridge.members.find((m) => m.port === '1')
        : undefined;
    expect(member?.acceptableFrameTypes).toBe('tagged-only');
  });

  it('setPortIngressFiltering writes the 802.1Q mechanism flag on the bridge port (#69)', () => {
    let state = addPreset(initialState, 'switch');
    const [sw] = state.topology.devices.map((d) => d.id);
    state = setPortIngressFiltering(state, sw!, '1', false);
    const chassis = state.topology.devices.find((d) => d.id === sw);
    const bridge = chassis?.functions.find((fn) => fn.kind === 'bridging');
    const member =
      bridge && bridge.kind === 'bridging'
        ? bridge.members.find((m) => m.port === '1')
        : undefined;
    expect(member?.ingressFiltering).toBe(false);
  });
});

describe('setSwitchPortCount (#125)', () => {
  it('grows an unmanaged switch to 8 ports with 8 matching members', () => {
    const { state, ids } = placed(initialState, 'unmanaged-switch');
    const next = setSwitchPortCount(state, ids[0]!, 8);
    const sw = next.topology.devices.find((d) => d.id === ids[0])!;
    expect(sw.ports.map((p) => p.id)).toEqual([
      '1', '2', '3', '4', '5', '6', '7', '8',
    ]);
    const bridge = sw.functions.find((fn) => fn.kind === 'bridging');
    const members = bridge?.kind === 'bridging' ? bridge.members : [];
    expect(members).toHaveLength(8);
    for (const port of sw.ports) {
      expect(members.some((m) => m.port === port.id)).toBe(true);
    }
    // The done-when: after cabling six hosts, a 7th still finds a free port.
    expect(
      sw.ports.filter(
        (p) => !portOccupied(next.topology, sw.id, p.id),
      ).length,
    ).toBe(8);
  });

  it('leaves a seventh host a free eighth jack after six hosts are cabled (#125 done-when)', () => {
    let state = addPreset(initialState, 'unmanaged-switch');
    const sw = state.topology.devices[0]!.id;
    state = setSwitchPortCount(state, sw, 8);
    for (let i = 1; i <= 6; i++) {
      state = addPreset(state, 'host');
      const host = state.topology.devices.at(-1)!.id;
      state = startLink(state, host, '1');
      state = completeLink(state, sw, String(i));
    }
    state = addPreset(state, 'host');
    const seventh = state.topology.devices.at(-1)!.id;
    state = startLink(state, seventh, '1');
    state = completeLink(state, sw, '7');
    expect(state.topology.links).toHaveLength(7);
    expect(portOccupied(state.topology, sw, '8')).toBe(false);
  });

  it('grows a managed switch and keeps stp plus existing member edits', () => {
    let state = addPreset(initialState, 'switch');
    const [sw] = state.topology.devices.map((d) => d.id);
    state = setPvid(state, sw!, '1', 20);
    state = setSwitchPortCount(state, sw!, 16);
    const chassis = state.topology.devices.find((d) => d.id === sw)!;
    const bridge = chassis.functions.find((fn) => fn.kind === 'bridging');
    const members = bridge?.kind === 'bridging' ? bridge.members : [];
    expect(chassis.ports).toHaveLength(16);
    expect(members).toHaveLength(16);
    expect(members.find((m) => m.port === '1')?.pvid).toBe(20);
    expect(chassis.functions.some((fn) => fn.kind === 'stp')).toBe(true);
  });

  it('shrinks only across free ports and keeps the first count', () => {
    const { state, ids } = placed(initialState, 'switch');
    const sw = ids[0]!;
    const grown = setSwitchPortCount(state, sw, 16);
    const next = setSwitchPortCount(grown, sw, 5);
    const chassis = next.topology.devices.find((d) => d.id === sw)!;
    expect(chassis.ports.map((p) => p.id)).toEqual(['1', '2', '3', '4', '5']);
    const bridge = chassis.functions.find((fn) => fn.kind === 'bridging');
    const members = bridge?.kind === 'bridging' ? bridge.members : [];
    expect(members).toHaveLength(5);
  });

  it('refuses to shrink below a cabled port - notice, no silent unlink', () => {
    let state = addPreset(initialState, 'unmanaged-switch');
    const [sw] = state.topology.devices.map((d) => d.id);
    state = setSwitchPortCount(state, sw!, 8);
    state = addPreset(state, 'host');
    const host = state.topology.devices.at(-1)!.id;
    state = startLink(state, host, '1');
    state = completeLink(state, sw!, '8');
    const before = JSON.stringify(
      state.topology.devices.find((d) => d.id === sw),
    );
    const next = setSwitchPortCount(state, sw!, 5);
    expect(next.notice).toMatch(/unlink|link/i);
    expect(
      JSON.stringify(next.topology.devices.find((d) => d.id === sw)),
    ).toBe(before);
    expect(next.topology.links).toEqual(state.topology.links);
  });

  it('refuses to shrink below the pending link port - no dangling endpoint (#125)', () => {
    let state = addPreset(initialState, 'unmanaged-switch');
    const sw = state.topology.devices[0]!.id;
    state = setSwitchPortCount(state, sw, 8);
    state = startLink(state, sw, '8');
    const next = setSwitchPortCount(state, sw, 5);
    expect(next.notice).toMatch(/link/i);
    expect(next.pendingLink).toEqual({ device: sw, port: '8' });
    expect(next.topology.devices.find((d) => d.id === sw)?.ports).toHaveLength(8);
  });

  it('refuses a count that is not a market SKU', () => {
    const { state, ids } = placed(initialState, 'switch');
    const next = setSwitchPortCount(state, ids[0]!, 7);
    expect(next.notice).toMatch(/5, 8, 16, 24 or 48/);
  });

  it('is refused on a chassis with no bridging function', () => {
    const { state, ids } = placed(initialState, 'host');
    const next = setSwitchPortCount(state, ids[0]!, 8);
    expect(next.notice).toBeDefined();
    expect(
      next.topology.devices.find((d) => d.id === ids[0])!.ports,
    ).toHaveLength(1);
  });

  it('is refused on an L3 switch - the SVI composition is not resizable', () => {
    const { state, ids } = placed(initialState, 'l3-switch');
    const before = JSON.stringify(
      state.topology.devices.find((d) => d.id === ids[0]),
    );
    const next = setSwitchPortCount(state, ids[0]!, 8);
    expect(next.notice).toBeDefined();
    expect(
      JSON.stringify(next.topology.devices.find((d) => d.id === ids[0])),
    ).toBe(before);
  });
});

describe('setRouterPortCount (#124)', () => {
  it('grows the LAN to four jacks on the one bridge - no second subnet', () => {
    const { state, ids } = placed(initialState, 'router');
    const next = setRouterPortCount(state, ids[0]!, 'lan', 4);
    const rtr = next.topology.devices.find((d) => d.id === ids[0])!;
    const lanPorts = rtr.ports
      .filter((p) => ['lan', 'lan2', 'lan3', 'lan4'].includes(p.id))
      .map((p) => p.id)
      .sort();
    expect(lanPorts).toEqual(['lan', 'lan2', 'lan3', 'lan4']);
    for (const id of lanPorts) {
      expect(rtr.ports.find((p) => p.id === id)?.ownedBy).toBe('br');
    }
    const bridge = rtr.functions.find((fn) => fn.kind === 'bridging');
    const members = bridge?.kind === 'bridging' ? bridge.members : [];
    expect(
      members.map((m) => m.port).sort(),
    ).toEqual(['lan', 'lan-svi', 'lan2', 'lan3', 'lan4']);
    // One network: the routing function keeps exactly the one LAN SVI plus
    // the WAN - no lan2 iface was invented.
    const rt = rtr.functions.find((fn) => fn.kind === 'routing');
    expect(rt?.kind === 'routing' ? rt.ifaces.map((i) => i.id).sort() : []).toEqual([
      'lan-svi',
      'wan',
    ]);
  });

  it('a grown LAN jack joins the PVID the existing jacks are on (#124)', () => {
    const { state, ids } = placed(initialState, 'router');
    let next = setPvid(state, ids[0]!, 'lan', 10);
    next = setRouterPortCount(next, ids[0]!, 'lan', 2);
    const rtr = next.topology.devices.find((d) => d.id === ids[0])!;
    const bridge = rtr.functions.find((fn) => fn.kind === 'bridging');
    const lan2 =
      bridge?.kind === 'bridging'
        ? bridge.members.find((m) => m.port === 'lan2')
        : undefined;
    expect(lan2?.pvid).toBe(10);
  });

  it('a second WAN is a routed uplink iface with its own default route (#124)', () => {
    const { state, ids } = placed(initialState, 'router');
    const next = setRouterPortCount(state, ids[0]!, 'wan', 2);
    const rtr = next.topology.devices.find((d) => d.id === ids[0])!;
    expect(rtr.ports.find((p) => p.id === 'wan2')?.ownedBy).toBe('rt');
    const rt = rtr.functions.find((fn) => fn.kind === 'routing');
    const wan2 = rt?.kind === 'routing' ? rt.ifaces.find((i) => i.id === 'wan2') : undefined;
    expect(wan2?.ip).toBe('198.51.100.2');
    expect(wan2?.prefix).toBe(24);
    // Identity is unique against everything that existed before the grow
    // (#85's collision class) - the new topology contains it by definition.
    const inUse = new Set<string>();
    for (const device of state.topology.devices) {
      if (device.mac !== undefined) inUse.add(device.mac);
      for (const fn of device.functions) {
        if (fn.kind === 'routing') for (const iface of fn.ifaces) inUse.add(iface.mac);
        if (fn.kind === 'stp') inUse.add(fn.baseMac);
      }
    }
    expect(inUse.has(wan2!.mac!)).toBe(false);
    expect(
      rt?.kind === 'routing'
        ? rt.routes.some((r) => r.via === '198.51.100.1')
        : false,
    ).toBe(true);
  });

  it('shrinking the WAN removes the iface and the default route it carried (#124)', () => {
    const { state, ids } = placed(initialState, 'router');
    let next = setRouterPortCount(state, ids[0]!, 'wan', 2);
    next = setRouterPortCount(next, ids[0]!, 'wan', 1);
    const rtr = next.topology.devices.find((d) => d.id === ids[0])!;
    expect(rtr.ports.some((p) => p.id === 'wan2')).toBe(false);
    const rt = rtr.functions.find((fn) => fn.kind === 'routing');
    expect(rt?.kind === 'routing' ? rt.ifaces.map((i) => i.id) : []).toEqual([
      'lan-svi',
      'wan',
    ]);
    expect(
      rt?.kind === 'routing' ? rt.routes.some((r) => r.via === '198.51.100.1') : true,
    ).toBe(false);
    // The shipped default is untouched.
    expect(
      rt?.kind === 'routing' ? rt.routes.some((r) => r.via === '203.0.113.1') : false,
    ).toBe(true);
  });

  it('refuses to shrink below a cabled or pending LAN jack (#124)', () => {
    const { state, ids } = placed(initialState, 'router');
    let next = setRouterPortCount(state, ids[0]!, 'lan', 2);
    const rtr = ids[0]!;
    next = addPreset(next, 'host');
    const host = next.topology.devices.at(-1)!.id;
    next = startLink(next, host, '1');
    next = completeLink(next, rtr, 'lan2');
    const before = JSON.stringify(next.topology.devices.find((d) => d.id === rtr));
    const refused = setRouterPortCount(next, rtr, 'lan', 1);
    expect(refused.notice).toMatch(/unlink/i);
    expect(
      JSON.stringify(refused.topology.devices.find((d) => d.id === rtr)),
    ).toBe(before);

    let pendingState = setRouterPortCount(next, rtr, 'lan', 4);
    pendingState = startLink(pendingState, rtr, 'lan4');
    const pendingRefused = setRouterPortCount(pendingState, rtr, 'lan', 2);
    expect(pendingRefused.notice).toMatch(/link/i);
    expect(pendingRefused.pendingLink).toEqual({ device: rtr, port: 'lan4' });
  });

  it('refuses a count outside the range, and non-router chassis (#124)', () => {
    const { state, ids } = placed(initialState, 'router');
    expect(setRouterPortCount(state, ids[0]!, 'lan', 0).notice).toMatch(/1 to 8/);
    expect(setRouterPortCount(state, ids[0]!, 'lan', 9).notice).toMatch(/1 to 8/);
    expect(setRouterPortCount(state, ids[0]!, 'wan', 3).notice).toMatch(/1 to 2/);
    const host = placed(state, 'host');
    expect(
      setRouterPortCount(host.state, host.ids[0]!, 'lan', 2).notice,
    ).toMatch(/Only a router/);
    const l3 = placed(state, 'l3-switch');
    expect(
      setRouterPortCount(l3.state, l3.ids[0]!, 'wan', 2).notice,
    ).toMatch(/Only a router/);
  });

  it('two routers allocate distinct wan2 MACs - the used-set is global (#124)', () => {
    let state = addPreset(initialState, 'router');
    state = addPreset(state, 'router');
    const [a, b] = state.topology.devices.map((d) => d.id);
    const before = new Set<string>();
    for (const device of state.topology.devices) {
      for (const fn of device.functions) {
        if (fn.kind === 'routing') for (const iface of fn.ifaces) before.add(iface.mac);
      }
    }
    state = setRouterPortCount(state, a!, 'wan', 2);
    state = setRouterPortCount(state, b!, 'wan', 2);
    const wan2Macs = state.topology.devices
      .filter((d) => [a, b].includes(d.id))
      .map((d) => {
        const rt = d.functions.find((fn) => fn.kind === 'routing');
        return rt?.kind === 'routing'
          ? rt.ifaces.find((iface) => iface.id === 'wan2')?.mac
          : undefined;
      });
    expect(wan2Macs[0]).toBeDefined();
    expect(wan2Macs[1]).toBeDefined();
    expect(wan2Macs[0]).not.toBe(wan2Macs[1]);
    for (const mac of wan2Macs) {
      expect(before.has(mac!)).toBe(false);
    }
  });

  it('a pending link on a surviving port survives a LAN shrink (#124)', () => {
    const { state, ids } = placed(initialState, 'router');
    let next = setRouterPortCount(state, ids[0]!, 'lan', 3);
    next = startLink(next, ids[0]!, 'lan');
    const after = setRouterPortCount(next, ids[0]!, 'lan', 1);
    expect(after.notice).toBeNull();
    expect(after.pendingLink).toEqual({ device: ids[0], port: 'lan' });
    expect(
      after.topology.devices
        .find((d) => d.id === ids[0])!
        .ports.some((p) => p.id === 'lan2' || p.id === 'lan3'),
    ).toBe(false);
  });
});

describe('NAT on/off (#150)', () => {
  it('a placed router has NAT; turning it off removes the function', () => {
    let state = addPreset(initialState, 'router');
    const id = state.topology.devices[0]!.id;
    const hasNat = (s: EditorState) =>
      s.topology.devices[0]!.functions.some((fn) => fn.kind === 'nat');
    expect(hasNat(state)).toBe(true);
    state = setNatOn(state, id, false);
    expect(hasNat(state)).toBe(false);
    state = setNatOn(state, id, true);
    expect(hasNat(state)).toBe(true);
    const nat = state.topology.devices[0]!.functions.find((fn) => fn.kind === 'nat');
    expect(nat && nat.kind === 'nat' ? nat.on : null).toBe('rt');
  });

  it('a second placed router still has NAT after the first was turned off', () => {
    let state = addPreset(initialState, 'router');
    const first = state.topology.devices[0]!.id;
    state = setNatOn(state, first, false);
    state = addPreset(state, 'router');
    const second = state.topology.devices[1]!;
    expect(second.functions.some((fn) => fn.kind === 'nat')).toBe(true);
  });
});

describe('inter-VLAN firewall editor (#151)', () => {
  it('add/set/remove firewall rules on a routing chassis', () => {
    let state = addPreset(initialState, 'l3-switch');
    const id = state.topology.devices[0]!.id;
    const rules = (s: EditorState) => {
      const fn = s.topology.devices[0]!.functions.find((f) => f.kind === 'routing');
      return fn && fn.kind === 'routing' ? fn.firewall : [];
    };
    expect(rules(state)).toEqual([]);
    state = addFirewallRule(state, id, { from: 20, to: 10, action: 'deny' });
    expect(rules(state)).toEqual([{ from: 20, to: 10, action: 'deny' }]);
    state = setFirewallRule(state, id, 0, { action: 'allow' });
    expect(rules(state)[0]?.action).toBe('allow');
    state = removeFirewallRule(state, id, 0);
    expect(rules(state)).toEqual([]);
  });

  it('rejects an invalid VLAN or action and preserves state', () => {
    let state = addPreset(initialState, 'router');
    const id = state.topology.devices[0]!.id;
    const before = state.topology;
    state = addFirewallRule(state, id, { from: 0, to: 10, action: 'deny' });
    expect(state.notice).toMatch(/invalid/i);
    expect(state.topology).toBe(before);
  });
});

describe('AP SSID VLAN mapping (#152)', () => {
  it('setWirelessAp writes SSID and VLAN and keeps the wifi member in sync', () => {
    let state = addPreset(initialState, 'access-point');
    const ap = state.topology.devices[0]!.id;
    state = setWirelessAp(state, ap, 'wlan', { ssid: 'guest', vlan: 30 });
    const chassis = state.topology.devices[0]!;
    const wlan = chassis.functions.find((fn) => fn.kind === 'wireless');
    expect(wlan && wlan.kind === 'wireless' ? wlan.ssid : null).toBe('guest');
    expect(wlan && wlan.kind === 'wireless' ? wlan.vlan : null).toBe(30);
    const br = chassis.functions.find((fn) => fn.kind === 'bridging');
    const wifi = br && br.kind === 'bridging'
      ? br.members.find((m) => m.port === 'wifi')
      : undefined;
    expect(wifi?.pvid).toBe(30);
    expect(wifi ? [...wifi.untaggedVlans] : []).toEqual([30]);
    const up = br && br.kind === 'bridging'
      ? br.members.find((m) => m.port === 'up')
      : undefined;
    expect(up?.taggedVlans.has(10)).toBe(true);
  });

  it('setWirelessAp rejects a non-AP wireless function and an out-of-range VLAN', () => {
    let state = addPreset(initialState, 'access-point');
    const ap = state.topology.devices[0]!.id;
    const before = state.topology;
    state = setWirelessAp(state, ap, 'wlan', { vlan: 0 });
    expect(state.notice).toMatch(/invalid/i);
    expect(state.topology).toBe(before);
    state = setWirelessAp({ ...state, notice: null }, ap, 'br', { ssid: 'x' });
    expect(state.notice).toMatch(/AP wireless/i);
  });
});

describe('removeLink (#175)', () => {
  it('returns the exact state reference when linkId is unknown', () => {
    let state = addPreset(initialState, 'host');
    state = addPreset(state, 'host');
    const [a, b] = state.topology.devices.map((d) => d.id);
    state = startLink(state, a!, '1');
    state = completeLink(state, b!, '1');
    const result = removeLink(state, 'nonexistent');
    expect(result).toBe(state);
  });

  it('removes only the named link, frees both ports for re-cabling, clears notice, and preserves siblings', () => {
    let state = placePreset(initialState, 'switch', { x: 10, y: 20 });
    state = placePreset(state, 'host', { x: 100, y: 20 });
    state = placePreset(state, 'host', { x: 200, y: 20 });
    const [sw, h1, h2] = state.topology.devices.map((d) => d.id);
    state = startLink(state, h1!, '1');
    state = completeLink(state, sw!, '1');
    state = startLink(state, h2!, '1');
    state = completeLink(state, sw!, '2');
    const [firstLink, secondLink] = state.topology.links;
    state = startLink(state, sw!, '3');
    state = { ...state, notice: 'stale notice', selected: sw! };

    const devicesBefore = state.topology.devices;
    const seqBefore = state.seq;
    const layoutBefore = state.layout;
    const pendingBefore = state.pendingLink;

    const after = removeLink(state, firstLink!.id);
    expect(after.topology.links).toEqual([secondLink]);
    expect(after.notice).toBeNull();
    expect(after.topology.devices).toBe(devicesBefore);
    expect(after.seq).toBe(seqBefore);
    expect(after.layout).toBe(layoutBefore);
    expect(after.selected).toBe(sw);
    expect(after.pendingLink).toBe(pendingBefore);

    expect(portOccupied(after.topology, h1!, '1')).toBe(false);
    expect(portOccupied(after.topology, sw!, '1')).toBe(false);
    const swChassis = after.topology.devices.find((d) => d.id === sw)!;
    const h1Chassis = after.topology.devices.find((d) => d.id === h1)!;
    expect(freePorts(after.topology, swChassis)).toContain('1');
    expect(freePorts(after.topology, h1Chassis)).toContain('1');

    // Re-cabling both freed ports succeeds.
    let recabled = cancelLink(after);
    recabled = startLink(recabled, h1!, '1');
    recabled = completeLink(recabled, sw!, '1');
    expect(recabled.topology.links).toHaveLength(2);
    expect(portOccupied(recabled.topology, h1!, '1')).toBe(true);
    expect(portOccupied(recabled.topology, sw!, '1')).toBe(true);
  });

  it('unlinking occupied higher-numbered ports lets switch and router port-count shrink succeed without deleting a device', () => {
    // Switch 8 -> 5 after unlinking port 8
    let swState = addPreset(initialState, 'unmanaged-switch');
    const sw = swState.topology.devices[0]!.id;
    swState = setSwitchPortCount(swState, sw, 8);
    swState = addPreset(swState, 'host');
    const h = swState.topology.devices.at(-1)!.id;
    swState = startLink(swState, h, '1');
    swState = completeLink(swState, sw, '8');
    const swLinkId = swState.topology.links[0]!.id;
    expect(setSwitchPortCount(swState, sw, 5).notice).toMatch(/unlink/i);

    swState = removeLink(swState, swLinkId);
    swState = setSwitchPortCount(swState, sw, 5);
    expect(swState.notice).toBeNull();
    expect(swState.topology.devices).toHaveLength(2);
    expect(swState.topology.devices.find((d) => d.id === sw)!.ports).toHaveLength(5);

    // Router LAN 4 -> 1 and WAN 2 -> 1 after unlinking
    let rtrState = addPreset(initialState, 'router');
    const rtr = rtrState.topology.devices[0]!.id;
    rtrState = setRouterPortCount(rtrState, rtr, 'lan', 4);
    rtrState = setRouterPortCount(rtrState, rtr, 'wan', 2);
    rtrState = addPreset(rtrState, 'host');
    const lanHost = rtrState.topology.devices.at(-1)!.id;
    rtrState = addPreset(rtrState, 'modem');
    const wanModem = rtrState.topology.devices.at(-1)!.id;
    rtrState = startLink(rtrState, lanHost, '1');
    rtrState = completeLink(rtrState, rtr, 'lan4');
    rtrState = startLink(rtrState, wanModem, '1');
    rtrState = completeLink(rtrState, rtr, 'wan2');
    const [lanLink, wanLink] = rtrState.topology.links;

    expect(setRouterPortCount(rtrState, rtr, 'lan', 1).notice).toMatch(/unlink/i);
    expect(setRouterPortCount(rtrState, rtr, 'wan', 1).notice).toMatch(/unlink/i);

    rtrState = removeLink(rtrState, lanLink!.id);
    rtrState = setRouterPortCount(rtrState, rtr, 'lan', 1);
    expect(rtrState.notice).toBeNull();
    expect(rtrState.topology.devices.find((d) => d.id === rtr)!.ports.some((p) => p.id === 'lan4')).toBe(false);

    rtrState = removeLink(rtrState, wanLink!.id);
    rtrState = setRouterPortCount(rtrState, rtr, 'wan', 1);
    expect(rtrState.notice).toBeNull();
    expect(rtrState.topology.devices.find((d) => d.id === rtr)!.ports.some((p) => p.id === 'wan2')).toBe(false);
    expect(rtrState.topology.devices).toHaveLength(3);
  });

  it('removeDevice still removes incident links (regression)', () => {
    let state = addPreset(initialState, 'host');
    state = addPreset(state, 'switch');
    state = addPreset(state, 'host');
    const [h1, sw, h2] = state.topology.devices.map((d) => d.id);
    state = startLink(state, h1!, '1');
    state = completeLink(state, sw!, '1');
    state = startLink(state, h2!, '1');
    state = completeLink(state, sw!, '2');
    state = removeDevice(state, h1!);
    expect(state.topology.links).toHaveLength(1);
    expect(state.topology.links[0]?.a.device).toBe(h2);
  });

  it('scopes duplicate link ids by topology index, removes only the first match when index is omitted, and rejects mismatched indices', () => {
    let state = addPreset(initialState, 'switch');
    state = addPreset(state, 'host');
    state = addPreset(state, 'host');
    const [sw, h1, h2] = state.topology.devices.map((d) => d.id);
    const link0 = {
      id: 'dup',
      a: { device: h1!, port: '1' },
      b: { device: sw!, port: '1' },
      medium: 'wired' as const,
    };
    const link1 = {
      id: 'dup',
      a: { device: h2!, port: '1' },
      b: { device: sw!, port: '2' },
      medium: 'wired' as const,
    };
    state = {
      ...state,
      topology: { ...state.topology, links: [link0, link1] },
    };

    // Index-scoped removal removes only index 1, leaving index 0 intact.
    const removedSecond = removeLink(state, 'dup', 1);
    expect(removedSecond.topology.links).toEqual([link0]);

    // Omitted index removes only the first matching link, never all matches.
    const removedFirst = removeLink(state, 'dup');
    expect(removedFirst.topology.links).toEqual([link1]);

    // Out-of-range, negative, NaN, and wrong-ID indices are exact identity no-ops.
    expect(removeLink(state, 'dup', 99)).toBe(state);
    expect(removeLink(state, 'dup', -1)).toBe(state);
    expect(removeLink(state, 'dup', Number.NaN)).toBe(state);
    expect(removeLink(state, 'other', 0)).toBe(state);
  });

  it('removes a link with an empty-string id cleanly', () => {
    let state = addPreset(initialState, 'host');
    state = addPreset(state, 'switch');
    const [h1, sw] = state.topology.devices.map((d) => d.id);
    state = {
      ...state,
      topology: {
        ...state.topology,
        links: [
          {
            id: '',
            a: { device: h1!, port: '1' },
            b: { device: sw!, port: '1' },
            medium: 'wired',
          },
        ],
      },
    };
    const after = removeLink(state, '', 0);
    expect(after.topology.links).toEqual([]);
    expect(after.notice).toBeNull();
  });
});

describe('setLinkUp (#178)', () => {
  it('returns the exact state reference for unknown linkId, bad indices, non-boolean up, and redundant same-state calls', () => {
    let state = addPreset(initialState, 'host');
    state = addPreset(state, 'host');
    const [a, b] = state.topology.devices.map((d) => d.id);
    state = startLink(state, a!, '1');
    state = completeLink(state, b!, '1');
    const linkId = state.topology.links[0]!.id;

    expect(setLinkUp(state, 'nonexistent', false)).toBe(state);
    expect(setLinkUp(state, linkId, false, -1)).toBe(state);
    expect(setLinkUp(state, linkId, false, 99)).toBe(state);
    expect(setLinkUp(state, linkId, false, Number.NaN)).toBe(state);
    expect(setLinkUp(state, 'wrong-id', false, 0)).toBe(state);
    expect(setLinkUp(state, linkId, 'false' as unknown as boolean)).toBe(state);

    // Already up (omitted up)
    expect(setLinkUp(state, linkId, true)).toBe(state);

    // Imported explicit up: true is already up
    const explicitUpState: EditorState = {
      ...state,
      topology: {
        ...state.topology,
        links: [{ ...state.topology.links[0]!, up: true }],
      },
    };
    expect(setLinkUp(explicitUpState, linkId, true)).toBe(explicitUpState);

    // Already down
    const downState = setLinkUp(state, linkId, false);
    expect(downState).not.toBe(state);
    expect(setLinkUp(downState, linkId, false)).toBe(downState);
  });

  it('sets up: false on only the targeted link, clears notice, preserves siblings, and omits up when restored', () => {
    let state = placePreset(initialState, 'switch', { x: 10, y: 20 });
    state = placePreset(state, 'host', { x: 100, y: 20 });
    state = placePreset(state, 'host', { x: 200, y: 20 });
    const [sw, h1, h2] = state.topology.devices.map((d) => d.id);
    state = startLink(state, h1!, '1');
    state = completeLink(state, sw!, '1');
    state = startLink(state, h2!, '1');
    state = completeLink(state, sw!, '2');
    const [firstLink, secondLink] = state.topology.links;
    state = startLink(state, sw!, '3');
    state = { ...state, notice: 'stale notice', selected: sw! };

    const devicesBefore = state.topology.devices;
    const seqBefore = state.seq;
    const layoutBefore = state.layout;
    const pendingBefore = state.pendingLink;

    const downState = setLinkUp(state, firstLink!.id, false);
    expect(downState.topology.links[0]?.up).toBe(false);
    expect(downState.topology.links[1]).toBe(secondLink);
    expect(downState.notice).toBeNull();
    expect(downState.topology.devices).toBe(devicesBefore);
    expect(downState.seq).toBe(seqBefore);
    expect(downState.layout).toBe(layoutBefore);
    expect(downState.selected).toBe(sw);
    expect(downState.pendingLink).toBe(pendingBefore);

    const downJson = exportSandbox(downState.topology, downState.layout);
    expect(JSON.parse(downJson).topology.links[0].up).toBe(false);
    expect(importSandbox(downJson).topology.links[0]?.up).toBe(false);

    const upState = setLinkUp({ ...downState, notice: 'another notice' }, firstLink!.id, true);
    expect('up' in upState.topology.links[0]!).toBe(false);
    expect(upState.topology.links[0]?.up).toBeUndefined();
    expect(upState.topology.links[1]).toBe(secondLink);
    expect(upState.notice).toBeNull();

    const upJson = exportSandbox(upState.topology, upState.layout);
    expect('up' in JSON.parse(upJson).topology.links[0]).toBe(false);
    expect('up' in importSandbox(upJson).topology.links[0]!).toBe(false);
  });

  it('scopes duplicate link ids by index, toggles only first match when index is omitted, and handles empty-string ids', () => {
    let state = addPreset(initialState, 'switch');
    state = addPreset(state, 'host');
    state = addPreset(state, 'host');
    const [sw, h1, h2] = state.topology.devices.map((d) => d.id);
    const link0 = {
      id: 'dup',
      a: { device: h1!, port: '1' },
      b: { device: sw!, port: '1' },
      medium: 'wired' as const,
    };
    const link1 = {
      id: 'dup',
      a: { device: h2!, port: '1' },
      b: { device: sw!, port: '2' },
      medium: 'wired' as const,
    };
    state = {
      ...state,
      topology: { ...state.topology, links: [link0, link1] },
    };

    const downSecond = setLinkUp(state, 'dup', false, 1);
    expect(downSecond.topology.links[0]?.up).toBeUndefined();
    expect(downSecond.topology.links[1]?.up).toBe(false);

    const downFirst = setLinkUp(state, 'dup', false);
    expect(downFirst.topology.links[0]?.up).toBe(false);
    expect(downFirst.topology.links[1]?.up).toBeUndefined();

    // Empty-string link id
    const emptyState: EditorState = {
      ...state,
      topology: {
        ...state.topology,
        links: [{ ...link0, id: '' }],
      },
    };
    const emptyDown = setLinkUp(emptyState, '', false, 0);
    expect(emptyDown.topology.links[0]?.up).toBe(false);
    const emptyUp = setLinkUp(emptyDown, '', true, 0);
    expect('up' in emptyUp.topology.links[0]!).toBe(false);
  });
});

describe('setStpOn (#181)', () => {
  it('newly placed switch and l3-switch still carry stp; unmanaged-switch and host are refused without mutation', () => {
    let state = initialState;
    state = addPreset(state, 'switch');
    state = addPreset(state, 'l3-switch');
    state = addPreset(state, 'unmanaged-switch');
    state = addPreset(state, 'host');
    const [sw, l3, unm, host] = state.topology.devices;

    expect(sw!.functions.some((fn) => fn.kind === 'stp')).toBe(true);
    expect(l3!.functions.some((fn) => fn.kind === 'stp')).toBe(true);
    expect(unm!.functions.some((fn) => fn.kind === 'stp')).toBe(false);
    expect(host!.functions.some((fn) => fn.kind === 'stp')).toBe(false);

    const unmBefore = unm!.functions;
    const unmRes = setStpOn(state, unm!.id, true);
    expect(unmRes.notice).toBe('STP needs a VLAN-aware bridging function');
    expect(unmRes.topology.devices.find((d) => d.id === unm!.id)!.functions).toBe(unmBefore);

    const hostBefore = host!.functions;
    const hostRes = setStpOn(state, host!.id, true);
    expect(hostRes.notice).toBe('STP needs a VLAN-aware bridging function');
    expect(hostRes.topology.devices.find((d) => d.id === host!.id)!.functions).toBe(hostBefore);

    const missingRes = setStpOn(state, 'no-such-device', true);
    expect(missingRes.notice).toBe('STP needs a VLAN-aware bridging function');

    // Non-boolean runtime guard returns exact state identity
    expect(setStpOn(state, sw!.id, 'yes' as unknown as boolean)).toBe(state);
  });

  it('is idempotent for same-state calls, returning exact identity when notice is null and clearing non-null notice', () => {
    let state = addPreset(initialState, 'switch');
    const sw = state.topology.devices[0]!.id;

    expect(state.notice).toBeNull();
    expect(setStpOn(state, sw, true)).toBe(state);

    const withNotice: EditorState = { ...state, notice: 'stale notice' };
    const clearedOn = setStpOn(withNotice, sw, true);
    expect(clearedOn).not.toBe(withNotice);
    expect(clearedOn.notice).toBeNull();
    expect(clearedOn.topology).toBe(withNotice.topology);

    const offState = setStpOn(state, sw, false);
    expect(offState.notice).toBeNull();
    expect(setStpOn(offState, sw, false)).toBe(offState);

    const offWithNotice: EditorState = { ...offState, notice: 'stale notice' };
    const clearedOff = setStpOn(offWithNotice, sw, false);
    expect(clearedOff).not.toBe(offWithNotice);
    expect(clearedOff.notice).toBeNull();
    expect(clearedOff.topology).toBe(offWithNotice.topology);
  });

  it('turning STP off removes only stp while preserving bridging, routing, port members, selected, layout, and seq', () => {
    let state = placePreset(initialState, 'l3-switch', { x: 40, y: 80 });
    const l3 = state.topology.devices[0]!.id;
    const before = state.topology.devices[0]!;
    const bridgeBefore = before.functions.find((fn) => fn.kind === 'bridging');
    const routingBefore = before.functions.find((fn) => fn.kind === 'routing');
    const seqBefore = state.seq;
    const layoutBefore = state.layout;
    const selectedBefore = state.selected;

    const offState = setStpOn({ ...state, notice: 'old' }, l3, false);
    const after = offState.topology.devices[0]!;
    expect(after.functions.some((fn) => fn.kind === 'stp')).toBe(false);
    expect(after.functions.find((fn) => fn.kind === 'bridging')).toBe(bridgeBefore);
    expect(after.functions.find((fn) => fn.kind === 'routing')).toBe(routingBefore);
    expect(offState.selected).toBe(selectedBefore);
    expect(offState.layout).toBe(layoutBefore);
    expect(offState.seq).toBe(seqBefore);
    expect(offState.notice).toBeNull();
  });

  it('turning STP back on restores stp with exact original baseMac, avoids fn.id and case-insensitive baseMac collisions', () => {
    let state = addPreset(initialState, 'switch');
    const sw = state.topology.devices[0]!.id;
    const origStp = state.topology.devices[0]!.functions.find((fn) => fn.kind === 'stp');
    expect(origStp?.kind).toBe('stp');
    const origBaseMac = origStp?.kind === 'stp' ? origStp.baseMac : '';

    // Off -> on restores original baseMac, bridge id, and default priority
    const offState = setStpOn(state, sw, false);
    const onState = setStpOn(offState, sw, true);
    const restoredStp = onState.topology.devices[0]!.functions.find((fn) => fn.kind === 'stp');
    expect(restoredStp?.kind).toBe('stp');
    if (restoredStp?.kind === 'stp') {
      expect(restoredStp.id).toBe('stp');
      expect(restoredStp.bridge).toBe('br');
      expect(restoredStp.priority).toBe(defaults.stp.priority);
      expect(restoredStp.baseMac).toBe(origBaseMac);
    }

    // fn.id collision: imported bridge already uses id 'stp' -> picks 'stp-2'
    const renamedBridgeState: EditorState = {
      ...offState,
      topology: {
        ...offState.topology,
        devices: offState.topology.devices.map((d) =>
          d.id === sw
            ? {
                ...d,
                ports: d.ports.map((p) => ({ ...p, ownedBy: 'stp' })),
                functions: d.functions.map((fn) =>
                  fn.kind === 'bridging' ? { ...fn, id: 'stp' } : fn,
                ),
              }
            : d,
        ),
      },
    };
    const idCollisionOn = setStpOn(renamedBridgeState, sw, true);
    const stp2 = idCollisionOn.topology.devices[0]!.functions.find((fn) => fn.kind === 'stp');
    expect(stp2?.kind).toBe('stp');
    if (stp2?.kind === 'stp') {
      expect(stp2.id).toBe('stp-2');
      expect(stp2.bridge).toBe('stp');
    }

    // Case-insensitive baseMac collision across device.mac, iface.mac, and uppercase imported stp.baseMac
    let colState = addPreset(initialState, 'switch'); // switch-1 -> orig baseMac 02:00:00:00:04:00
    colState = addPreset(colState, 'switch'); // switch-2
    colState = addPreset(colState, 'host'); // host-3
    colState = addPreset(colState, 'router'); // router-4
    const [sw1Id, sw2Id, h3Id, r4Id] = colState.topology.devices.map((d) => d.id);
    colState = setStpOn(colState, sw1Id!, false);
    // Occupy switch-1's original MAC (uppercase) on sw2's stp.baseMac,
    // counter=1 fallback (02:00:00:00:01:01 uppercase) on host-3 device.mac,
    // counter=2 fallback (02:00:00:00:02:01 uppercase) on router-4 iface.mac.
    colState = {
      ...colState,
      topology: {
        ...colState.topology,
        devices: colState.topology.devices.map((d) => {
          if (d.id === sw2Id) {
            return {
              ...d,
              functions: d.functions.map((fn) =>
                fn.kind === 'stp' ? { ...fn, baseMac: '02:00:00:00:04:00'.toUpperCase() } : fn,
              ),
            };
          }
          if (d.id === h3Id) {
            return { ...d, mac: '02:00:00:00:01:01'.toUpperCase() };
          }
          if (d.id === r4Id) {
            return {
              ...d,
              functions: d.functions.map((fn) =>
                fn.kind === 'routing'
                  ? {
                      ...fn,
                      ifaces: fn.ifaces.map((iface, idx) =>
                        idx === 0 ? { ...iface, mac: '02:00:00:00:02:01'.toUpperCase() } : iface,
                      ),
                    }
                  : fn,
              ),
            };
          }
          return d;
        }),
      },
    };
    const resolved = setStpOn(colState, sw1Id!, true);
    const resolvedStp = resolved.topology.devices
      .find((d) => d.id === sw1Id)!
      .functions.find((fn) => fn.kind === 'stp');
    expect(resolvedStp?.kind).toBe('stp');
    if (resolvedStp?.kind === 'stp') {
      expect(resolvedStp.baseMac).toBe('02:00:00:00:03:01');
    }
  });
});

describe('setWireless & setRadioChannel (#183)', () => {
  it('setWireless edits ssid and vlan on ap, mesh-node (syncing wifi + bh), and extender without touching sibling wireless functions', () => {
    // access-point (ap)
    let apState = addPreset(initialState, 'access-point');
    const apId = apState.topology.devices[0]!.id;
    apState = setWireless(apState, apId, 'wlan', { ssid: '  office  ', vlan: 20 });
    expect(apState.notice).toBeNull();
    const ap = apState.topology.devices[0]!;
    const apWlan = ap.functions.find((fn) => fn.id === 'wlan');
    expect(apWlan?.kind === 'wireless' ? apWlan.ssid : '').toBe('office');
    expect(apWlan?.kind === 'wireless' ? apWlan.vlan : 0).toBe(20);
    const apBr = ap.functions.find((fn) => fn.kind === 'bridging');
    expect(apBr?.kind).toBe('bridging');
    if (apBr?.kind === 'bridging') {
      const wifi = apBr.members.find((m) => m.port === 'wifi')!;
      const up = apBr.members.find((m) => m.port === 'up')!;
      expect(wifi.pvid).toBe(20);
      expect([...wifi.untaggedVlans]).toEqual([20]);
      // Non-owned bridge port (up, ownedBy 'br') stays untouched
      expect(up.mode).toBe('trunk');
      expect(up.pvid).toBe(1);
      expect([...up.taggedVlans]).toEqual([10]);
      expect([...up.untaggedVlans]).toEqual([]);
    }

    // mesh-node (mesh): both wifi and bh are owned by 'wlan'
    let meshState = addPreset(initialState, 'mesh-node');
    const meshId = meshState.topology.devices[0]!.id;
    meshState = setWireless(meshState, meshId, 'wlan', { ssid: 'guest', vlan: 30 });
    expect(meshState.notice).toBeNull();
    const mesh = meshState.topology.devices[0]!;
    const meshWlan = mesh.functions.find((fn) => fn.id === 'wlan');
    expect(meshWlan?.kind === 'wireless' ? meshWlan.ssid : '').toBe('guest');
    expect(meshWlan?.kind === 'wireless' ? meshWlan.vlan : 0).toBe(30);
    const meshBr = mesh.functions.find((fn) => fn.kind === 'bridging');
    if (meshBr?.kind === 'bridging') {
      const wifi = meshBr.members.find((m) => m.port === 'wifi')!;
      const bh = meshBr.members.find((m) => m.port === 'bh')!;
      expect(wifi.pvid).toBe(30);
      expect([...wifi.untaggedVlans]).toEqual([30]);
      expect(bh.pvid).toBe(30);
      expect([...bh.untaggedVlans]).toEqual([30]);
    }

    // extender (ap + client sharing radio0): editing wlan-sta leaves wlan-ap & wifi untouched and vice versa
    let extState = addPreset(initialState, 'extender');
    const extId = extState.topology.devices[0]!.id;
    extState = setWireless(extState, extId, 'wlan-sta', { ssid: 'uplink', vlan: 40 });
    expect(extState.notice).toBeNull();
    let ext = extState.topology.devices[0]!;
    let extAp = ext.functions.find((fn) => fn.id === 'wlan-ap');
    let extSta = ext.functions.find((fn) => fn.id === 'wlan-sta');
    let extBr = ext.functions.find((fn) => fn.kind === 'bridging');
    expect(extSta?.kind === 'wireless' ? extSta.ssid : '').toBe('uplink');
    expect(extSta?.kind === 'wireless' ? extSta.vlan : 0).toBe(40);
    expect(extAp?.kind === 'wireless' ? extAp.ssid : '').toBe('main');
    expect(extAp?.kind === 'wireless' ? extAp.vlan : 0).toBe(10);
    if (extBr?.kind === 'bridging') {
      expect(extBr.members.find((m) => m.port === 'up')!.pvid).toBe(40);
      expect([...extBr.members.find((m) => m.port === 'up')!.untaggedVlans]).toEqual([40]);
      expect(extBr.members.find((m) => m.port === 'wifi')!.pvid).toBe(10);
      expect([...extBr.members.find((m) => m.port === 'wifi')!.untaggedVlans]).toEqual([10]);
    }

    extState = setWireless(extState, extId, 'wlan-ap', { ssid: 'recast', vlan: 50 });
    ext = extState.topology.devices[0]!;
    extAp = ext.functions.find((fn) => fn.id === 'wlan-ap');
    extSta = ext.functions.find((fn) => fn.id === 'wlan-sta');
    extBr = ext.functions.find((fn) => fn.kind === 'bridging');
    expect(extAp?.kind === 'wireless' ? extAp.ssid : '').toBe('recast');
    expect(extAp?.kind === 'wireless' ? extAp.vlan : 0).toBe(50);
    expect(extSta?.kind === 'wireless' ? extSta.ssid : '').toBe('uplink');
    expect(extSta?.kind === 'wireless' ? extSta.vlan : 0).toBe(40);
    if (extBr?.kind === 'bridging') {
      expect(extBr.members.find((m) => m.port === 'wifi')!.pvid).toBe(50);
      expect([...extBr.members.find((m) => m.port === 'wifi')!.untaggedVlans]).toEqual([50]);
      expect(extBr.members.find((m) => m.port === 'up')!.pvid).toBe(40);
      expect([...extBr.members.find((m) => m.port === 'up')!.untaggedVlans]).toEqual([40]);
    }
  });

  it('setWireless preserves unrelated BridgePort properties, rejects invalid patches atomically, and is idempotent', () => {
    let state = addPreset(initialState, 'access-point');
    const apId = state.topology.devices[0]!.id;
    // Customize unrelated BridgePort properties on wifi
    state = {
      ...state,
      topology: {
        ...state.topology,
        devices: state.topology.devices.map((d) =>
          d.id === apId
            ? {
                ...d,
                functions: d.functions.map((fn) =>
                  fn.kind === 'bridging'
                    ? {
                        ...fn,
                        members: fn.members.map((m) =>
                          m.port === 'wifi'
                            ? {
                                ...m,
                                mode: 'trunk' as const,
                                taggedVlans: new Set([99]),
                                acceptableFrameTypes: 'untagged-only' as const,
                                ingressFiltering: false,
                              }
                            : m,
                        ),
                      }
                    : fn,
                ),
              }
            : d,
        ),
      },
    };

    // Atomic rejections leave topology untouched
    const badVlan = setWireless(state, apId, 'wlan', { ssid: 'guest', vlan: 0 });
    expect(badVlan.notice).toBe('SSID VLAN invalid');
    expect(badVlan.topology).toBe(state.topology);

    const badSsid = setWireless(state, apId, 'wlan', { ssid: '   ', vlan: 20 });
    expect(badSsid.notice).toBe('SSID invalid');
    expect(badSsid.topology).toBe(state.topology);

    const badVlanHigh = setWireless(state, apId, 'wlan', { vlan: 4095 });
    expect(badVlanHigh.notice).toBe('SSID VLAN invalid');
    expect(badVlanHigh.topology).toBe(state.topology);

    const badFn = setWireless(state, apId, 'no-such-fn', { ssid: 'guest' });
    expect(badFn.notice).toBe('SSID mapping requires a wireless function');
    expect(badFn.topology).toBe(state.topology);

    const nonWirelessFn = setWireless(state, apId, 'br', { ssid: 'guest' });
    expect(nonWirelessFn.notice).toBe('SSID mapping requires a wireless function');
    expect(nonWirelessFn.topology).toBe(state.topology);

    // Valid VLAN update preserves mode, taggedVlans, acceptableFrameTypes, ingressFiltering
    const updated = setWireless(state, apId, 'wlan', { vlan: 25 });
    expect(updated.notice).toBeNull();
    const br = updated.topology.devices[0]!.functions.find((fn) => fn.kind === 'bridging');
    if (br?.kind === 'bridging') {
      const wifi = br.members.find((m) => m.port === 'wifi')!;
      expect(wifi.pvid).toBe(25);
      expect([...wifi.untaggedVlans]).toEqual([25]);
      expect(wifi.mode).toBe('trunk');
      expect([...wifi.taggedVlans]).toEqual([99]);
      expect(wifi.acceptableFrameTypes).toBe('untagged-only');
      expect(wifi.ingressFiltering).toBe(false);
    }

    // Idempotent no-op returns exact state identity when notice is null, or clears notice
    expect(setWireless(updated, apId, 'wlan', { ssid: 'main', vlan: 25 })).toBe(updated);
    const withNotice: EditorState = { ...updated, notice: 'old' };
    const cleared = setWireless(withNotice, apId, 'wlan', { ssid: 'main', vlan: 25 });
    expect(cleared).not.toBe(withNotice);
    expect(cleared.notice).toBeNull();
    expect(cleared.topology).toBe(withNotice.topology);
  });

  it('setWirelessAp remains backwards-compatible and rejects mesh/client functions', () => {
    let state = addPreset(initialState, 'mesh-node');
    state = addPreset(state, 'extender');
    const [meshId, extId] = state.topology.devices.map((d) => d.id);

    const meshReject = setWirelessAp(state, meshId!, 'wlan', { ssid: 'guest', vlan: 30 });
    expect(meshReject.notice).toBe('SSID mapping is an AP wireless function');
    expect(meshReject.topology).toBe(state.topology);

    const clientReject = setWirelessAp(state, extId!, 'wlan-sta', { ssid: 'up', vlan: 30 });
    expect(clientReject.notice).toBe('SSID mapping is an AP wireless function');
    expect(clientReject.topology).toBe(state.topology);

    const apAllowed = setWirelessAp(state, extId!, 'wlan-ap', { ssid: 'recast', vlan: 30 });
    expect(apAllowed.notice).toBeNull();
    const extAp = apAllowed.topology.devices[1]!.functions.find((fn) => fn.id === 'wlan-ap');
    expect(extAp?.kind === 'wireless' ? extAp.ssid : '').toBe('recast');
    expect(extAp?.kind === 'wireless' ? extAp.vlan : 0).toBe(30);
  });

  it('setRadioChannel sets positive safe integer, clears with undefined, round-trips JSON, validates, and is idempotent', () => {
    let state = addPreset(initialState, 'access-point');
    const apId = state.topology.devices[0]!.id;

    // Set channel 36
    const set36 = setRadioChannel(state, apId, 'radio0', 36);
    expect(set36.notice).toBeNull();
    expect(set36.topology.devices[0]!.radios[0]!.channel).toBe(36);

    // JSON round-trip with channel set
    const json36 = exportSandbox(set36.topology, set36.layout);
    expect(JSON.parse(json36).topology.devices[0].radios[0].channel).toBe(36);
    expect(importSandbox(json36).topology.devices[0]!.radios[0]!.channel).toBe(36);

    // Idempotent no-op when channel unchanged
    expect(setRadioChannel(set36, apId, 'radio0', 36)).toBe(set36);
    const withNotice: EditorState = { ...set36, notice: 'stale' };
    const clearedNotice = setRadioChannel(withNotice, apId, 'radio0', 36);
    expect(clearedNotice).not.toBe(withNotice);
    expect(clearedNotice.notice).toBeNull();
    expect(clearedNotice.topology).toBe(withNotice.topology);

    // Clear channel with undefined omits the key
    const cleared = setRadioChannel(set36, apId, 'radio0', undefined);
    expect(cleared.notice).toBeNull();
    expect('channel' in cleared.topology.devices[0]!.radios[0]!).toBe(false);
    expect(setRadioChannel(cleared, apId, 'radio0', undefined)).toBe(cleared);

    // JSON round-trip with channel cleared omits the key
    const jsonCleared = exportSandbox(cleared.topology, cleared.layout);
    expect('channel' in JSON.parse(jsonCleared).topology.devices[0].radios[0]).toBe(false);
    expect('channel' in importSandbox(jsonCleared).topology.devices[0]!.radios[0]!).toBe(false);

    // Reject invalid channels without mutating topology
    for (const bad of [0, -1, 3.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1, '36' as unknown as number]) {
      const res = setRadioChannel(set36, apId, 'radio0', bad);
      expect(res.notice).toBe('Radio channel must be a positive integer');
      expect(res.topology).toBe(set36.topology);
    }

    // Unknown device or unknown radio
    const badDevice = setRadioChannel(set36, 'no-such-device', 'radio0', 44);
    expect(badDevice.notice).toBe('Radio not found');
    expect(badDevice.topology).toBe(set36.topology);

    const badRadio = setRadioChannel(set36, apId, 'radio99', 44);
    expect(badRadio.notice).toBe('Radio not found');
    expect(badRadio.topology).toBe(set36.topology);
  });
});

describe('AP multi-SSID addWirelessAp & removeWirelessAp (#185)', () => {
  it('addWirelessAp adds wlan2/wifi2 (VLAN 20) and wlan3/wifi3 (VLAN 30) on access-point, preserves uplink trunk & wlan/wifi, and round-trips JSON', () => {
    let state = addPreset(initialState, 'access-point');
    const apId = state.topology.devices[0]!.id;

    // Runtime guard: non-string radioId returns state unchanged
    expect(addWirelessAp(state, apId, 123 as unknown as string)).toBe(state);

    // Add second SSID (wlan2 / wifi2)
    state = addWirelessAp(state, apId);
    expect(state.notice).toBeNull();
    let ap = state.topology.devices[0]!;
    expect(ap.ports.map((p) => p.id)).toContain('wifi2');
    expect(ap.ports.find((p) => p.id === 'wifi2')).toEqual({
      id: 'wifi2',
      mtu: defaults.portMtu,
      ownedBy: 'wlan2',
    });
    expect(ap.functions.find((fn) => fn.id === 'wlan2')).toEqual({
      kind: 'wireless',
      id: 'wlan2',
      radio: 'radio0',
      mode: 'ap',
      ssid: 'ssid-2',
      vlan: 20,
    });
    expect(ap.internal).toContainEqual({ from: 'wlan2', to: 'br' });

    const br2 = ap.functions.find((fn) => fn.kind === 'bridging');
    expect(br2?.kind).toBe('bridging');
    if (br2?.kind === 'bridging') {
      const m2 = br2.members.find((m) => m.port === 'wifi2');
      expect(m2).toBeDefined();
      expect(m2?.mode).toBe('access');
      expect(m2?.pvid).toBe(20);
      expect([...(m2?.untaggedVlans ?? [])]).toEqual([20]);
      expect([...(m2?.taggedVlans ?? [])]).toEqual([]);
      // Uplink trunk and original wlan/wifi remain untouched (ADR 0008)
      const up = br2.members.find((m) => m.port === 'up');
      expect([...(up?.taggedVlans ?? [])]).toEqual([10]);
      const wifi1 = br2.members.find((m) => m.port === 'wifi');
      expect(wifi1?.pvid).toBe(10);
    }

    // Add third SSID (wlan3 / wifi3)
    state = addWirelessAp(state, apId, 'radio0');
    expect(state.notice).toBeNull();
    ap = state.topology.devices[0]!;
    expect(ap.functions.find((fn) => fn.id === 'wlan3')).toEqual({
      kind: 'wireless',
      id: 'wlan3',
      radio: 'radio0',
      mode: 'ap',
      ssid: 'ssid-3',
      vlan: 30,
    });
    expect(ap.ports.find((p) => p.id === 'wifi3')).toEqual({
      id: 'wifi3',
      mtu: defaults.portMtu,
      ownedBy: 'wlan3',
    });
    expect(ap.internal).toContainEqual({ from: 'wlan3', to: 'br' });

    const br3 = ap.functions.find((fn) => fn.kind === 'bridging');
    if (br3?.kind === 'bridging') {
      expect([...(br3.members.find((m) => m.port === 'up')?.taggedVlans ?? [])]).toEqual([10]);
      expect(br3.members.find((m) => m.port === 'wifi3')?.pvid).toBe(30);
    }

    // JSON round-trip preserves all 3 wireless functions, ports, members, internal edges
    const json = exportSandbox(state.topology, state.layout);
    const reimported = importSandbox(json);
    const rAp = reimported.topology.devices[0]!;
    expect(rAp.functions.filter((fn) => fn.kind === 'wireless').map((fn) => fn.id)).toEqual([
      'wlan',
      'wlan2',
      'wlan3',
    ]);
    expect(rAp.ports.filter((p) => p.id.startsWith('wifi')).map((p) => p.id)).toEqual([
      'wifi',
      'wifi2',
      'wifi3',
    ]);
    expect(rAp.internal).toEqual([
      { from: 'wlan', to: 'br' },
      { from: 'wlan2', to: 'br' },
      { from: 'wlan3', to: 'br' },
    ]);
  });

  it('addWirelessAp avoids imported ID collisions, supports multi-radio chassis, and refuses non-AP or unbridged chassis', () => {
    // Collision avoidance: wlan2 exists as a function and wifi3 exists as a port
    let state = addPreset(initialState, 'access-point');
    const apId = state.topology.devices[0]!.id;
    state = {
      ...state,
      topology: {
        ...state.topology,
        devices: state.topology.devices.map((d) =>
          d.id === apId
            ? {
                ...d,
                ports: [...d.ports, { id: 'wifi3', mtu: defaults.portMtu, ownedBy: 'br' }],
                functions: [
                  ...d.functions,
                  {
                    kind: 'wireless' as const,
                    id: 'wlan2',
                    radio: 'radio0',
                    mode: 'ap' as const,
                    ssid: 'imported',
                    vlan: 20,
                  },
                ],
              }
            : d,
        ),
      },
    };
    const collided = addWirelessAp(state, apId);
    expect(collided.notice).toBeNull();
    const cAp = collided.topology.devices[0]!;
    // n=2 collides on wlan2, n=3 collides on wifi3 -> allocates n=4 (wlan4 / wifi4)
    expect(cAp.functions.some((fn) => fn.id === 'wlan4')).toBe(true);
    expect(cAp.ports.some((p) => p.id === 'wifi4' && p.ownedBy === 'wlan4')).toBe(true);

    // Multi-radio imported chassis: radio0 -> br0 (ap), radio1 -> br1 (ap), radio2 -> br2 (mesh only)
    let multi = addPreset(initialState, 'access-point');
    const mId = multi.topology.devices[0]!.id;
    multi = {
      ...multi,
      topology: {
        ...multi.topology,
        devices: multi.topology.devices.map((d) =>
          d.id === mId
            ? {
                ...d,
                radios: [
                  { id: 'radio0', band: '5' as const },
                  { id: 'radio1', band: '2.4' as const },
                  { id: 'radio2', band: '6' as const },
                ],
                ports: [
                  ...d.ports,
                  { id: 'wifi-r1', mtu: defaults.portMtu, ownedBy: 'wlan-r1' },
                  { id: 'wifi-m', mtu: defaults.portMtu, ownedBy: 'wlan-m' },
                ],
                functions: [
                  ...d.functions,
                  {
                    kind: 'wireless' as const,
                    id: 'wlan-r1',
                    radio: 'radio1',
                    mode: 'ap' as const,
                    ssid: 'r1-main',
                    vlan: 10,
                  },
                  {
                    kind: 'bridging' as const,
                    id: 'br1',
                    vlanAware: true,
                    members: [
                      {
                        port: 'wifi-r1',
                        mode: 'access' as const,
                        pvid: 10,
                        taggedVlans: new Set<number>(),
                        untaggedVlans: new Set([10]),
                        acceptableFrameTypes: defaults.acceptableFrameTypes,
                        ingressFiltering: defaults.ingressFiltering,
                      },
                    ],
                    fdb: new Map(),
                  },
                  {
                    kind: 'wireless' as const,
                    id: 'wlan-m',
                    radio: 'radio2',
                    mode: 'mesh' as const,
                    ssid: 'backhaul',
                    vlan: 10,
                  },
                ],
                internal: [
                  ...d.internal,
                  { from: 'wlan-r1', to: 'br1' },
                  { from: 'wlan-m', to: 'br1' },
                ],
              }
            : d,
        ),
      },
    };

    // Targeting radio1 attaches to br1, not br
    const addedR1 = addWirelessAp(multi, mId, 'radio1');
    expect(addedR1.notice).toBeNull();
    const mDev = addedR1.topology.devices[0]!;
    const addedFn = mDev.functions.find((fn) => fn.id === 'wlan2');
    expect(addedFn?.kind === 'wireless' ? addedFn.radio : '').toBe('radio1');
    expect(mDev.internal).toContainEqual({ from: 'wlan2', to: 'br1' });
    const br1 = mDev.functions.find((fn) => fn.id === 'br1');
    expect(br1?.kind === 'bridging' && br1.members.some((m) => m.port === 'wifi2')).toBe(true);
    const br0 = mDev.functions.find((fn) => fn.id === 'br');
    expect(br0?.kind === 'bridging' && br0.members.some((m) => m.port === 'wifi2')).toBe(false);

    // Targeting mesh-only radio2 refuses without mutating radio0 or topology
    const meshOnlyRefuse = addWirelessAp(multi, mId, 'radio2');
    expect(meshOnlyRefuse.notice).toBe('Adding an SSID requires a bridged AP radio');
    expect(meshOnlyRefuse.topology).toBe(multi.topology);

    // Refusals: mesh-node, host, unknown deviceId, unknown radioId, unbridged AP
    const meshState = addPreset(initialState, 'mesh-node');
    const meshId = meshState.topology.devices[0]!.id;
    const meshRefuse = addWirelessAp(meshState, meshId);
    expect(meshRefuse.notice).toBe('Adding an SSID requires a bridged AP radio');
    expect(meshRefuse.topology).toBe(meshState.topology);

    const hostState = addPreset(initialState, 'host');
    const hostId = hostState.topology.devices[0]!.id;
    const hostRefuse = addWirelessAp(hostState, hostId);
    expect(hostRefuse.notice).toBe('Adding an SSID requires a bridged AP radio');
    expect(hostRefuse.topology).toBe(hostState.topology);

    const unknownDev = addWirelessAp(multi, 'no-such-device');
    expect(unknownDev.notice).toBe('Adding an SSID requires a bridged AP radio');
    expect(unknownDev.topology).toBe(multi.topology);

    const unknownRadio = addWirelessAp(multi, mId, 'radio99');
    expect(unknownRadio.notice).toBe('Adding an SSID requires a bridged AP radio');
    expect(unknownRadio.topology).toBe(multi.topology);

    const unbridgedAp: EditorState = {
      ...state,
      topology: {
        ...state.topology,
        devices: state.topology.devices.map((d) => ({
          ...d,
          functions: d.functions.filter((fn) => fn.kind !== 'bridging'),
        })),
      },
    };
    const unbridgedRefuse = addWirelessAp(unbridgedAp, apId);
    expect(unbridgedRefuse.notice).toBe('Adding an SSID requires a bridged AP radio');
    expect(unbridgedRefuse.topology).toBe(unbridgedAp.topology);
  });

  it('removeWirelessAp enforces guards (last AP, non-AP, pendingLink, active link) and cleanly removes either wlan2 or original wlan', () => {
    let state = placePreset(initialState, 'access-point', { x: 100, y: 120 });
    state = addPreset(state, 'host');
    state = addPreset(state, 'extender');
    state = addPreset(state, 'mesh-node');
    const [apId, hostId, extId, meshId] = state.topology.devices.map((d) => d.id);

    // Runtime guard: non-string fnId returns state unchanged
    expect(removeWirelessAp(state, apId!, 42 as unknown as string)).toBe(state);

    // Refuse when only 1 AP SSID remains on radio0
    const lastApRefuse = removeWirelessAp(state, apId!, 'wlan');
    expect(lastApRefuse.notice).toBe('At least one AP SSID must remain on the radio');
    expect(lastApRefuse.topology).toBe(state.topology);

    // Refuse mesh, client, non-wireless, unknown fnId
    for (const [dev, fn] of [
      [meshId!, 'wlan'],
      [extId!, 'wlan-sta'],
      [apId!, 'br'],
      [apId!, 'no-such-fn'],
      ['no-such-dev', 'wlan'],
    ] as const) {
      const res = removeWirelessAp(state, dev, fn);
      expect(res.notice).toBe('Only an AP wireless function can be removed');
      expect(res.topology).toBe(state.topology);
    }

    // Add wlan2 / wifi2
    state = addWirelessAp(state, apId!);
    const seqBefore = state.seq;
    const layoutBefore = state.layout;
    const selectedBefore = state.selected;

    // Refuse when wifi2 has pendingLink
    const pendingState = startLink(state, apId!, 'wifi2');
    const pendingRefuse = removeWirelessAp(pendingState, apId!, 'wlan2');
    expect(pendingRefuse.notice).toBe('Port wifi2 is waiting for a link - cancel it first');
    expect(pendingRefuse.topology).toBe(pendingState.topology);

    // Refuse when wifi2 has an active link
    const linkedState = completeLink(pendingState, hostId!, '1');
    const linkId = linkedState.topology.links[0]!.id;
    const linkedRefuse = removeWirelessAp(linkedState, apId!, 'wlan2');
    expect(linkedRefuse.notice).toBe('Port wifi2 has links - unlink them first');
    expect(linkedRefuse.topology).toBe(linkedState.topology);

    // After removeLink, cleanly removes wlan2, wifi2, bridge member, and internal edge
    const unlinked = removeLink(linkedState, linkId);
    const removed2 = removeWirelessAp(unlinked, apId!, 'wlan2');
    expect(removed2.notice).toBeNull();
    const apAfter2 = removed2.topology.devices[0]!;
    expect(apAfter2.functions.some((fn) => fn.id === 'wlan2')).toBe(false);
    expect(apAfter2.functions.some((fn) => fn.id === 'wlan')).toBe(true);
    expect(apAfter2.ports.some((p) => p.id === 'wifi2')).toBe(false);
    expect(apAfter2.ports.some((p) => p.id === 'wifi')).toBe(true);
    const brAfter2 = apAfter2.functions.find((fn) => fn.kind === 'bridging');
    expect(brAfter2?.kind === 'bridging' && brAfter2.members.some((m) => m.port === 'wifi2')).toBe(false);
    expect(brAfter2?.kind === 'bridging' && brAfter2.members.some((m) => m.port === 'wifi')).toBe(true);
    expect(apAfter2.internal).toEqual([{ from: 'wlan', to: 'br' }]);
    expect(removed2.layout).toBe(unlinked.layout);
    expect(removed2.selected).toBe(unlinked.selected);
    expect(removed2.seq).toBe(unlinked.seq);
    expect(seqBefore).toBeGreaterThan(0);
    expect(layoutBefore).toBeDefined();
    expect(selectedBefore).toBeDefined();

    // Removing the original 'wlan' succeeds when 'wlan2' is still on radio0 and 'wifi' is uncabled
    const withTwo = addWirelessAp(removed2, apId!);
    const removedOrig = removeWirelessAp(withTwo, apId!, 'wlan');
    expect(removedOrig.notice).toBeNull();
    const apAfterOrig = removedOrig.topology.devices[0]!;
    expect(apAfterOrig.functions.some((fn) => fn.id === 'wlan')).toBe(false);
    expect(apAfterOrig.functions.some((fn) => fn.id === 'wlan2')).toBe(true);
    expect(apAfterOrig.ports.some((p) => p.id === 'wifi')).toBe(false);
    expect(apAfterOrig.ports.some((p) => p.id === 'wifi2')).toBe(true);
    expect(apAfterOrig.internal).toEqual([{ from: 'wlan2', to: 'br' }]);
  });
});
