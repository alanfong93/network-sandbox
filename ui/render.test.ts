import { describe, expect, it } from 'vitest';
import { addPreset, addFirewallRule, addResolverRecord, addWirelessAp, completeLink, initialState, removeLink, removeResolverRecord, removeWirelessAp, select, setHostAddress, setIspHandoff, setLinkUp, setNatOn, setPortAcceptable, setPvid, setRadioChannel, setResolverRecord, setRouterIfaceVlan, setRouterPortCount, setStpOn, setUntaggedVlans, setWireless, setWirelessAp, startLink } from './state';
import { renderInspector, renderLinks, renderTrace } from './render';
import { COLD_TRACE_NOTICE, runTrace } from './trace';

function switchedState() {
  let state = initialState;
  state = addPreset(state, 'host');
  state = addPreset(state, 'switch');
  const [h1, sw] = state.topology.devices.map((d) => d.id);
  state = startLink(state, h1!, '1');
  state = completeLink(state, sw!, '1');
  state = select(state, sw!);
  return { state, sw: sw!, h1: h1! };
}

describe('inspector', () => {
  it('a bridge port shows PVID (ingress) and Untagged VLANs (egress) as separate controls', () => {
    const { state } = switchedState();
    const html = renderInspector(state);
    expect(html).toMatch(/PVID \(ingress\)/);
    expect(html).toMatch(/Untagged VLANs \(egress\)/);
  });

  it('never renders the forbidden fused label (ADR 0008)', () => {
    const { state } = switchedState();
    expect(renderInspector(state)).not.toMatch(/Native VLAN \(PVID\)/);
  });

  it('a host shows address fields and no PVID control', () => {
    const { state, h1 } = switchedState();
    const html = renderInspector(select(state, h1));
    expect(html).toMatch(/Gateway/);
    expect(html).not.toMatch(/PVID \(ingress\)/);
  });

  it('a host shows the advertised resolver field with the shipped value (#126)', () => {
    const { state, h1 } = switchedState();
    const html = renderInspector(select(state, h1));
    expect(html).toMatch(/Resolver/);
    expect(html).toMatch(/data-action="resolver"/);
    expect(html).toMatch(/value="192\.168\.1\.1"/);
  });

  it('a resolver box shows the records editor and its shipped record (#126)', () => {
    let state = addPreset(initialState, 'resolver');
    const dns = state.topology.devices[0]!.id;
    const html = renderInspector(select(state, dns));
    expect(html).toMatch(/DNS server records/);
    expect(html).toMatch(/data-action="record-field"/);
    expect(html).toMatch(/data-action="record-add"/);
    expect(html).toMatch(/value="google\.com"/);
    expect(html).toMatch(/value="192\.0\.2\.1"/);
  });

  it('record edits land in the named row and removal drops only that row (#126)', () => {
    let state = addPreset(initialState, 'resolver');
    const dns = state.topology.devices[0]!.id;
    state = addResolverRecord(state, dns);
    state = setResolverRecord(state, dns, 1, { name: 'nas.home', ip: '192.168.1.50' });
    let chassis = state.topology.devices[0]!;
    const fn = chassis.functions.find((f) => f.kind === 'resolver');
    expect(fn?.kind === 'resolver' ? fn.records : []).toEqual([
      { name: 'google.com', ip: '192.0.2.1' },
      { name: 'nas.home', ip: '192.168.1.50' },
    ]);
    state = removeResolverRecord(state, dns, 0);
    chassis = state.topology.devices[0]!;
    const after = chassis.functions.find((f) => f.kind === 'resolver');
    expect(after?.kind === 'resolver' ? after.records : []).toEqual([
      { name: 'nas.home', ip: '192.168.1.50' },
    ]);
  });

  it('a switch shows the SKU port-count select at its current count (#125)', () => {
    let state = addPreset(initialState, 'unmanaged-switch');
    const sw = state.topology.devices[0]!.id;
    const html = renderInspector(select(state, sw));
    expect(html).toMatch(/Port count/);
    expect(html).toMatch(/data-action="switch-ports"/);
    expect(html).toMatch(/<option value="5" selected>/);
  });

  it('names a saved four-port switch as legacy without making it a SKU (#125)', () => {
    let state = addPreset(initialState, 'unmanaged-switch');
    const sw = state.topology.devices[0]!.id;
    const chassis = state.topology.devices[0]!;
    state = {
      ...state,
      topology: {
        ...state.topology,
        devices: [{ ...chassis, ports: chassis.ports.slice(0, 4), functions: chassis.functions.map((fn) =>
          fn.kind === 'bridging' ? { ...fn, members: fn.members.slice(0, 4) } : fn,
        ) }],
      },
    };
    const html = renderInspector(select(state, sw));
    expect(html).toMatch(/<option value="4" selected disabled>4 ports \(legacy\)<\/option>/);
    expect(html).not.toMatch(/<option value="4">4 ports<\/option>/);
  });

  it('an L3 switch and a host show no port-count control (#125)', () => {
    let state = addPreset(initialState, 'l3-switch');
    const l3 = state.topology.devices[0]!.id;
    expect(renderInspector(select(state, l3))).not.toMatch(/switch-ports/);
    state = addPreset(state, 'host');
    const h = state.topology.devices.at(-1)!.id;
    expect(renderInspector(select(state, h))).not.toMatch(/switch-ports/);
  });

  it('router inspector offers LAN count and WAN count inputs (#124)', () => {
    let state = addPreset(initialState, 'router');
    const rtr = state.topology.devices[0]!.id;
    const html = renderInspector(select(state, rtr));
    expect(html).toMatch(/LAN count/);
    expect(html).toMatch(/WAN count/);
    expect(html).toMatch(/data-action="router-lan-count"[^>]*value="1"/);
    expect(html).toMatch(/data-action="router-wan-count"[^>]*value="1"/);
  });

  it('an L3 switch offers no router count inputs (#124)', () => {
    let state = addPreset(initialState, 'l3-switch');
    const l3 = state.topology.devices[0]!.id;
    expect(renderInspector(select(state, l3))).not.toMatch(/router-lan-count/);
    expect(renderInspector(select(state, l3))).not.toMatch(/router-wan-count/);
  });

  it('the router LAN SVI port is not offered for cabling (#124)', () => {
    let state = addPreset(initialState, 'router');
    const rtr = state.topology.devices[0]!.id;
    const html = renderInspector(select(state, rtr));
    expect(html).not.toMatch(/data-port="lan-svi"/);
    expect(html).toMatch(/data-action="start-link"[^>]*data-port="lan"/);
  });

  it('a pre-ADR-0031 imported router keeps its shape and shows no count controls (#124)', () => {
    let state = addPreset(initialState, 'router');
    const chassis = state.topology.devices[0]!;
    const id = chassis.id;
    // Back-date to the old shape: a routed lan port, no bridge, no internal
    // edge - what a saved topology from before the change still imports as.
    chassis.ports = [
      { id: 'lan', mtu: chassis.ports[0]!.mtu, ownedBy: 'rt' },
      { id: 'wan', mtu: chassis.ports[0]!.mtu, ownedBy: 'rt' },
    ];
    chassis.functions = chassis.functions
      .filter((fn) => fn.kind !== 'bridging')
      .map((fn) => {
        if (fn.kind !== 'routing') return fn;
        return {
          ...fn,
          ifaces: fn.ifaces.map((iface) =>
            iface.id === 'lan-svi' ? { ...iface, id: 'lan' } : iface,
          ),
        };
      });
    chassis.internal = [];
    const html = renderInspector(select(state, id));
    expect(html).not.toMatch(/router-lan-count/);
    expect(html).not.toMatch(/router-wan-count/);
    expect(html).toMatch(/data-action="start-link"[^>]*data-port="lan"/);
  });

  it('a grown second WAN does not steal the egress - masquerade keeps following the first default (#124)', () => {
    let state = initialState;
    state = addPreset(state, 'router');
    state = addPreset(state, 'host');
    state = addPreset(state, 'host');
    const [rtr, h1, wanHost] = state.topology.devices.map((d) => d.id);
    state = setRouterIfaceVlan(state, rtr!, 'wan', undefined);
    state = setRouterPortCount(state, rtr!, 'wan', 2);
    state = startLink(state, h1!, '1');
    state = completeLink(state, rtr!, 'lan');
    state = startLink(state, wanHost!, '1');
    state = completeLink(state, rtr!, 'wan');
    state = setHostAddress(state, wanHost!, {
      ip: '203.0.113.1',
      prefix: 24,
      gateway: '203.0.113.2',
    });
    // Two defaults now name wan and wan2. First-wins in routes[] order keeps
    // the shipped wan default first (row 26) - the LAN host still egresses
    // wan and the reply still returns through the same NAT session.
    const trace = runTrace(state.topology, { from: h1!, dstIp: '203.0.113.1' });
    expect(trace.outcome).toBe('round-trip');
    expect(
      trace.requestHops.some(
        (hop) => hop.step === 'delivery' && hop.action === 'delivered' && hop.device === wanHost,
      ),
    ).toBe(true);
    expect(
      (trace.replyHops ?? []).some(
        (hop) => hop.step === 'delivery' && hop.action === 'delivered' && hop.device === h1,
      ),
    ).toBe(true);
  });

  it('two hosts on two router LAN jacks reach each other without a second subnet (#124 done-when)', () => {
    let state = initialState;
    state = addPreset(state, 'router');
    state = addPreset(state, 'host');
    state = addPreset(state, 'host');
    const [rtr, h1, h2] = state.topology.devices.map((d) => d.id);
    state = setRouterPortCount(state, rtr!, 'lan', 4);
    state = setRouterPortCount(state, rtr!, 'wan', 2);
    state = startLink(state, h1!, '1');
    state = completeLink(state, rtr!, 'lan');
    state = startLink(state, h2!, '1');
    state = completeLink(state, rtr!, 'lan3');
    const h2Ip = state.topology.devices.find((d) => d.id === h2)!.ip!;
    const trace = runTrace(state.topology, { from: h1!, dstIp: h2Ip });
    // Delivered both ways - the ARP between the two jacks resolved through
    // the one LAN bridge (the #124 tripwire).
    expect(trace.outcome).toBe('round-trip');
    // One network: the request never routes - there is no route-lookup hop
    // between two hosts on the same subnet.
    expect(
      trace.requestHops.some((hop) => hop.step === 'route-lookup'),
    ).toBe(false);
    expect(trace.requestHops.some((hop) => hop.step === 'delivery' && hop.action === 'delivered' && hop.device === h2)).toBe(true);
  });

  it('the router answers a LAN host at its own SVI address (#129 done-when)', () => {
    let state = initialState;
    state = addPreset(state, 'router');
    state = addPreset(state, 'host');
    const [rtr, h1] = state.topology.devices.map((d) => d.id);
    state = startLink(state, h1!, '1');
    state = completeLink(state, rtr!, 'lan');
    const trace = runTrace(state.topology, { from: h1!, dstIp: '192.168.1.1' });
    expect(trace.outcome).toBe('round-trip');
    expect(
      trace.requestHops.some(
        (hop) => hop.step === 'delivery' && hop.action === 'delivered' && hop.device === rtr,
      ),
    ).toBe(true);
    expect(
      (trace.replyHops ?? []).some(
        (hop) => hop.step === 'delivery' && hop.action === 'delivered' && hop.device === h1,
      ),
    ).toBe(true);
    // The reply originated through the router's routing function, not a
    // host send: its first leg is the router's own route-lookup.
    expect(
      (trace.replyHops ?? []).some(
        (hop) => hop.device === rtr && hop.step === 'route-lookup' && hop.action === 'forwarded',
      ),
    ).toBe(true);
  });

  it('a LAN host reaches a WAN-side host through the SVI punt and masquerade (#124)', () => {
    let state = initialState;
    state = addPreset(state, 'router');
    state = addPreset(state, 'host');
    state = addPreset(state, 'host');
    const [rtr, h1, wanHost] = state.topology.devices.map((d) => d.id);
    // A direct host on the WAN jack needs the no-tag handoff - the shipped
    // tag 500 is for the modem path (#68's clear-the-tag control).
    state = setRouterIfaceVlan(state, rtr!, 'wan', undefined);
    state = startLink(state, h1!, '1');
    state = completeLink(state, rtr!, 'lan');
    state = startLink(state, wanHost!, '1');
    state = completeLink(state, rtr!, 'wan');
    // The WAN-side host is the shipped default route's via: the exact
    // gateway the router ARPs for on the WAN segment.
    state = setHostAddress(state, wanHost!, {
      ip: '203.0.113.1',
      prefix: 24,
      gateway: '203.0.113.2',
    });
    const trace = runTrace(state.topology, { from: h1!, dstIp: '203.0.113.1' });
    expect(trace.outcome).toBe('round-trip');
    // The request punted through the SVI into routing - without the punt
    // the frame would flood the LAN bridge and die.
    expect(
      trace.requestHops.some((hop) => hop.step === 'route-lookup' && hop.device === rtr),
    ).toBe(true);
    expect(
      trace.requestHops.some(
        (hop) => hop.step === 'delivery' && hop.action === 'delivered' && hop.device === wanHost,
      ),
    ).toBe(true);
    // The reply returns through the NAT session to the LAN host.
    expect(
      (trace.replyHops ?? []).some(
        (hop) => hop.step === 'delivery' && hop.action === 'delivered' && hop.device === h1,
      ),
    ).toBe(true);
  });

  it('a LAN host DISCOVER gets an OFFER from the placed router (#147)', () => {
    let state = addPreset(initialState, 'router');
    state = addPreset(state, 'host');
    const [rtr, h1] = state.topology.devices.map((d) => d.id);
    state = startLink(state, h1!, '1');
    state = completeLink(state, rtr!, 'lan');
    const html = renderInspector(select(state, rtr!));
    expect(html).toMatch(/data-action="scope-field"/);
    const trace = runTrace(state.topology, { from: h1!, kind: 'dhcp-discover' });
    expect(
      trace.requestHops.some(
        (hop) => hop.device === rtr && hop.step === 'dhcp-server' && hop.reasonCode === 'dhcp-server:forwarded',
      ),
    ).toBe(true);
  });

  it('router inspector has a NAT checkbox, checked by default (#150)', () => {
    let state = addPreset(initialState, 'router');
    const rtr = state.topology.devices[0]!.id;
    const html = renderInspector(select(state, rtr));
    expect(html).toMatch(/data-action="nat-on"/);
    expect(html).toMatch(/data-action="nat-on"[^>]*checked|checked[^>]*data-action="nat-on"/);
    state = setNatOn(state, rtr, false);
    const off = renderInspector(select(state, rtr));
    expect(off).toMatch(/data-action="nat-on"/);
    expect(off).not.toMatch(/data-action="nat-on"[^>]*checked/);
  });

  it('turning NAT off removes masquerade hops; a new router still has NAT (#150)', () => {
    let state = initialState;
    state = addPreset(state, 'router');
    state = addPreset(state, 'host');
    state = addPreset(state, 'host');
    const [rtr, h1, wanHost] = state.topology.devices.map((d) => d.id);
    state = setRouterIfaceVlan(state, rtr!, 'wan', undefined);
    state = startLink(state, h1!, '1');
    state = completeLink(state, rtr!, 'lan');
    state = startLink(state, wanHost!, '1');
    state = completeLink(state, rtr!, 'wan');
    state = setHostAddress(state, wanHost!, {
      ip: '203.0.113.1',
      prefix: 24,
      gateway: '203.0.113.2',
    });
    const withNat = runTrace(state.topology, { from: h1!, dstIp: '203.0.113.1' });
    expect(withNat.requestHops.some((hop) => hop.step === 'nat')).toBe(true);
    state = setNatOn(state, rtr!, false);
    const without = runTrace(state.topology, { from: h1!, dstIp: '203.0.113.1' });
    expect(without.requestHops.some((hop) => hop.step === 'nat')).toBe(false);
    state = addPreset(state, 'router');
    expect(state.topology.devices[3]!.functions.some((fn) => fn.kind === 'nat')).toBe(true);
  });

  it('router inspector has a WAN VLAN control, not Native VLAN (PVID)', () => {
    let state = addPreset(initialState, 'router');
    const rtr = state.topology.devices[0]!.id;
    const html = renderInspector(select(state, rtr));
    expect(html).toMatch(/WAN VLAN/);
    expect(html).toMatch(/data-action="iface-vlan"/);
    expect(html).not.toMatch(/Native VLAN \(PVID\)/);
  });

  it('modem inspector names the ISP check (PPPoE, VLAN 500)', () => {
    let state = addPreset(initialState, 'modem');
    const ont = state.topology.devices[0]!.id;
    const html = renderInspector(select(state, ont));
    expect(html).toMatch(/ISP check/);
    expect(html).toMatch(/PPPoE/i);
    expect(html).toMatch(/VLAN 500/);
  });

  it('modem inspector offers ISP mode and VLAN tag controls (#68)', () => {
    let state = addPreset(initialState, 'modem');
    const ont = state.topology.devices[0]!.id;
    const html = renderInspector(select(state, ont));
    expect(html).toMatch(/data-action="isp-mode"/);
    expect(html).toMatch(/<option value="pppoe" selected>/);
    expect(html).toMatch(/<option value="dhcp">/);
    expect(html).toMatch(/<option value="static">/);
    expect(html).toMatch(/data-action="isp-vlan-tag"/);
    expect(html).toMatch(/data-action="isp-vlan-tag" value="500"/);
    // Switched state: selected attr follows mode, tag and summary line
    // are fresh, not literals (#68 review).
    state = setIspHandoff(state, ont, { mode: 'dhcp' });
    state = setIspHandoff(state, ont, { vlanTag: 300 });
    const switched = renderInspector(select(state, ont));
    expect(switched).toMatch(/<option value="dhcp" selected>/);
    expect(switched).not.toMatch(/<option value="pppoe" selected>/);
    expect(switched).toMatch(/data-action="isp-vlan-tag" value="300"/);
    expect(switched).toMatch(/ISP check: DHCP, required VLAN 300/);
    // No-tag handoff: summary says so, input renders empty.
    state = setIspHandoff(state, ont, { vlanTag: undefined });
    const untagged = renderInspector(select(state, ont));
    expect(untagged).toMatch(/ISP check: DHCP, no VLAN tag/);
    expect(untagged).toMatch(/data-action="isp-vlan-tag" value=""/);
  });

  it('inspector offers only free ports for linking', () => {
    let state = addPreset(initialState, 'router');
    state = addPreset(state, 'modem');
    const [rtr, ont] = state.topology.devices.map((d) => d.id);
    state = startLink(state, rtr!, 'wan');
    state = completeLink(state, ont!, '1');
    state = select(state, rtr!);
    const html = renderInspector(state);
    expect(html).toMatch(/data-port="lan"/);
    expect(html).not.toMatch(/data-action="start-link"[^>]*data-port="wan"/);
  });

  it('dhcp-server inspector shows editable scope controls (resolver, never dns)', () => {
    let state = addPreset(initialState, 'dhcp-server');
    const srv = state.topology.devices[0]!.id;
    const html = renderInspector(select(state, srv));
    expect(html).toMatch(/data-action="scope-field"/);
    for (const field of ['vlan', 'poolStart', 'poolEnd', 'gateway', 'resolver']) {
      expect(html).toMatch(new RegExp(`data-field="${field}"`));
    }
    expect(html).not.toMatch(/\bdns\b/i);
  });

  it('L3-switch SVI ports expose no independent iface-vlan control (#83)', () => {
    let state = addPreset(initialState, 'l3-switch');
    const l3s = state.topology.devices[0]!.id;
    const html = renderInspector(select(state, l3s));
    // The SVI composition is a preset invariant: iface.vlan and the
    // bridging member's VLAN are one mechanism. An independent control on
    // either half can desynchronise them silently, so neither SVI iface
    // renders the generic sub-interface VLAN input.
    expect(html).not.toMatch(/data-action="iface-vlan"[^>]*data-iface="svi10"/);
    expect(html).not.toMatch(/data-action="iface-vlan"[^>]*data-iface="svi20"/);
    expect(html).not.toMatch(/VLAN \(svi10\)/);
    expect(html).not.toMatch(/VLAN \(svi20\)/);
  });

  it('a chassis with an stp function renders an STP priority control; a bare chassis does not (#69)', () => {
    let state = addPreset(initialState, 'switch');
    const sw = state.topology.devices[0]!.id;
    const html = renderInspector(select(state, sw));
    expect(html).toMatch(/STP priority/);
    expect(html).toMatch(/data-action="stp-priority"[^>]*value="32768"/);
    state = addPreset(state, 'unmanaged-switch');
    const usw = state.topology.devices[1]!.id;
    const bare = renderInspector(select(state, usw));
    expect(bare).not.toMatch(/STP priority/);
    expect(bare).not.toMatch(/data-action="stp-priority"/);
  });

  it('the acceptable-frame-types select marks the current rule as selected (#69)', () => {
    let state = addPreset(initialState, 'switch');
    const sw = state.topology.devices[0]!.id;
    state = setPortAcceptable(state, sw, '1', 'tagged-only');
    const html = renderInspector(select(state, sw));
    expect(html).toMatch(
      /<option value="tagged-only" selected>tagged only<\/option>/,
    );
    // Port 1's own select must not still mark 'all'; other ports keep theirs.
    const port1 = html.match(
      /<fieldset class="port"><legend>Port 1<\/legend>[\s\S]*?<\/fieldset>/,
    )?.[0];
    expect(port1).toBeDefined();
    expect(port1).toMatch(/<option value="tagged-only" selected>tagged only<\/option>/);
    expect(port1).not.toMatch(/<option value="all" selected>/);
  });

  it('bridge-member ports render Acceptable frame types and Ingress filtering controls (#69)', () => {
    let state = addPreset(initialState, 'switch');
    const sw = state.topology.devices[0]!.id;
    const html = renderInspector(select(state, sw));
    expect(html).toMatch(/Acceptable frame types/);
    expect(html).toMatch(/data-action="acceptable"/);
    for (const option of ['all', 'tagged-only', 'untagged-only']) {
      expect(html).toMatch(new RegExp(`value="${option}"`));
    }
    expect(html).toMatch(/Ingress filtering/);
    expect(html).toMatch(/data-action="ingress-filtering"/);
    expect(html).toMatch(/type="checkbox"[^>]*data-action="ingress-filtering"[^>]*checked/);
    // ADR 0008: no control is ever labelled Native VLAN (PVID).
    expect(html).not.toMatch(/Native VLAN \(PVID\)/);
  });

  it('L3-switch SVI ports expose no independent PVID/untagged/tagged controls (#83, other half)', () => {
    let state = addPreset(initialState, 'l3-switch');
    const l3s = state.topology.devices[0]!.id;
    const html = renderInspector(select(state, l3s));
    // Routed egress out an SVI is gated by the member's carried VLANs
    // (src/bridge.ts egress-membership), so editing the member's PVID or
    // untagged set while iface.vlan stays put desyncs the same composition
    // from the other direction. The SVI member port renders no bridge-member
    // VLAN controls either - the access ports keep theirs.
    for (const svi of ['svi10', 'svi20']) {
      const fieldset = new RegExp(`<fieldset class="port"><legend>Port ${svi}</legend>`);
      expect(html).not.toMatch(fieldset);
    }
    expect(html).toMatch(/<fieldset class="port"><legend>Port 1<\/legend>/);
    expect(html).toMatch(/data-action="pvid"[^>]*value="1"/);
  });

  it('an rt-owned bridge member with no matching routing iface keeps its controls (cycle 3)', () => {
    // Import-only shape: a bridging member whose port is owned by the
    // routing function, but the routing function carries no iface with that
    // port id. The engine's SVI composition requires the iface-id match
    // (src/walk.ts sviBridgeMember), so this port is NOT an SVI - its
    // bridge-member VLANs are live L2 config (a flooded frame reads them at
    // egress, src/bridge.ts) and must stay editable.
    let state = addPreset(initialState, 'l3-switch');
    const l3s = state.topology.devices[0]!.id;
    const chassis = state.topology.devices.find((d) => d.id === l3s)!;
    const rt = chassis.functions.find((fn) => fn.kind === 'routing');
    if (rt?.kind !== 'routing') throw new Error('expected routing');
    // Drop every routing iface: svi10/svi20 stay rt-owned bridge members,
    // but nothing routes through them anymore.
    chassis.functions = chassis.functions.map((fn) =>
      fn.kind === 'routing' ? { ...fn, ifaces: [] } : fn,
    );
    const html = renderInspector(select(state, l3s));
    expect(html).toMatch(/<fieldset class="port"><legend>Port svi10<\/legend>/);
    expect(html).toMatch(/<fieldset class="port"><legend>Port svi20<\/legend>/);
    expect(html).toMatch(/data-action="pvid"/);
  });

  it('unmanaged-switch ports keep only the live acceptable-frame-types control - the inert VLAN controls are hidden (ADR 0007, #67)', () => {
    let state = addPreset(initialState, 'unmanaged-switch');
    const usw = state.topology.devices[0]!.id;
    const html = renderInspector(select(state, usw));
    // The inert membership controls: no mode, no PVID, no untagged, no
    // tagged, no ingress filtering (isMember is vacuously true on a
    // VLAN-blind bridge, so the filtering drop branch is unreachable).
    // Alan's call: hide, not disable.
    expect(html).not.toMatch(/data-action="mode"/);
    expect(html).not.toMatch(/PVID \(ingress\)/);
    expect(html).not.toMatch(/data-action="untagged"/);
    expect(html).not.toMatch(/data-action="tagged"/);
    expect(html).not.toMatch(/data-action="ingress-filtering"/);
    // Acceptable frame types STAYS: src/bridge.ts enforces it
    // unconditionally, VLAN-blind or not - hiding a live control would be
    // the false affordance in reverse (#96 review cycle 1).
    expect(html).toMatch(/data-action="acceptable"/);
  });

  it('the unmanaged chassis renders the one-broadcast-domain capability note once, with the port count (#67)', () => {
    let state = addPreset(initialState, 'unmanaged-switch');
    const usw = state.topology.devices[0]!.id;
    const html = renderInspector(select(state, usw));
    expect(html).toMatch(
      /This switch has no VLAN awareness - all 5 ports are one broadcast domain/,
    );
    expect(html).toMatch(/No configurable per-port VLAN membership/);
    // Once per chassis, not once per port.
    const occurrences = html.match(/no VLAN awareness/g)?.length ?? 0;
    expect(occurrences).toBe(1);
  });

  it('the note counts the VLAN-blind bridge members, not the chassis ports (#96 review cycle 1)', () => {
    let state = addPreset(initialState, 'unmanaged-switch');
    const usw = state.topology.devices[0]!.id;
    const chassis = state.topology.devices.find((d) => d.id === usw)!;
    const bridge = chassis.functions.find((fn) => fn.kind === 'bridging');
    if (bridge?.kind === 'bridging') bridge.members.splice(2); // 2 of 4 ports
    const html = renderInspector(select(state, usw));
    expect(html).toMatch(/all 2 ports are one broadcast domain/);
  });

  it('renders one capability note per VLAN-blind bridge, each with its own member count (#97)', () => {
    let state = addPreset(initialState, 'unmanaged-switch');
    const usw = state.topology.devices[0]!.id;
    const chassis = state.topology.devices.find((d) => d.id === usw)!;
    const br = chassis.functions.find((fn) => fn.kind === 'bridging');
    if (br?.kind !== 'bridging') throw new Error('expected bridging');
    // Distinct counts (3 and 1) so a regression that reused the FIRST
    // bridge's count for every note cannot pass (review cycle 1).
    const secondBridge = { ...br, id: 'br2', members: br.members.slice(0, 3) };
    br.members = br.members.slice(3);
    chassis.functions = [...chassis.functions, secondBridge];
    const html = renderInspector(select(state, usw));
    // Two notes, one per VLAN-blind bridge, each with its own count.
    // The trailing period anchors the match: "domains" or any suffix after
    // "domain" must not satisfy the assertion (review cycle 2).
    const occurrences = html.match(/no VLAN awareness/g)?.length ?? 0;
    expect(occurrences).toBe(2);
    expect(html).toMatch(/all 3 ports are one broadcast domain\./);
    expect(html).toMatch(/all 2 ports are one broadcast domain\./);
  });

  it('a VLAN-blind bridge with zero members renders no capability note (#97)', () => {
    let state = addPreset(initialState, 'unmanaged-switch');
    const usw = state.topology.devices[0]!.id;
    const chassis = state.topology.devices.find((d) => d.id === usw)!;
    const br = chassis.functions.find((fn) => fn.kind === 'bridging');
    if (br?.kind !== 'bridging') throw new Error('expected bridging');
    // A degenerate import shape: an empty VLAN-blind bridge placed FIRST,
    // so the old single-find note picked it and rendered "all 0 ports".
    const emptyBridge = { ...br, id: 'br0', members: [] };
    chassis.functions = [emptyBridge, ...chassis.functions];
    const html = renderInspector(select(state, usw));
    expect(html).not.toMatch(/all 0 ports/);
    // The real bridge still gets its note.
    expect(html).toMatch(/all 5 ports are one broadcast domain/);
  });

  it('a mixed chassis renders the note for the VLAN-blind bridge only, and the aware bridge keeps its controls (#97)', () => {
    let state = addPreset(initialState, 'switch');
    const sw = state.topology.devices[0]!.id;
    const chassis = state.topology.devices.find((d) => d.id === sw)!;
    const br = chassis.functions.find((fn) => fn.kind === 'bridging');
    if (br?.kind !== 'bridging') throw new Error('expected bridging');
    const blindBridge = {
      ...br,
      id: 'br2',
      vlanAware: false,
      members: br.members.slice(0, 2),
    };
    chassis.functions = [...chassis.functions, blindBridge];
    const html = renderInspector(select(state, sw));
    const occurrences = html.match(/no VLAN awareness/g)?.length ?? 0;
    expect(occurrences).toBe(1);
    expect(html).toMatch(/all 2 ports are one broadcast domain/);
    expect(html).toMatch(/data-action="pvid"/);
  });

  it('detection is the owning function vlanAware flag, never the preset id (#67)', () => {
    // A vlan-aware chassis that happens to carry the unmanaged preset id
    // keeps its controls (function is the source of truth, ADR 0013).
    let state = addPreset(initialState, 'switch');
    const sw = state.topology.devices[0]!.id;
    const chassis = state.topology.devices.find((d) => d.id === sw)!;
    chassis.preset = 'unmanaged-switch';
    const mislabeled = renderInspector(select(state, sw));
    expect(mislabeled).toMatch(/data-action="pvid"/);
    // And the reverse: a chassis with no preset id but a VLAN-blind bridge
    // gets the note and no controls.
    state = addPreset(state, 'unmanaged-switch');
    const usw = state.topology.devices[1]!.id;
    const bare = state.topology.devices.find((d) => d.id === usw)!;
    delete bare.preset;
    const stripped = renderInspector(select(state, usw));
    expect(stripped).not.toMatch(/data-action="pvid"/);
    expect(stripped).toMatch(/no VLAN awareness/);
  });

  it('managed switch and AP bridge ports keep their VLAN controls (#67 regression)', () => {
    let state = addPreset(initialState, 'switch');
    const sw = state.topology.devices[0]!.id;
    const managedHtml = renderInspector(select(state, sw));
    expect(managedHtml).toMatch(/data-action="mode"/);
    expect(managedHtml).toMatch(/PVID \(ingress\)/);
    expect(managedHtml).toMatch(/data-action="untagged"/);
    expect(managedHtml).toMatch(/data-action="tagged"/);
    state = addPreset(state, 'access-point');
    const ap = state.topology.devices[1]!.id;
    const apHtml = renderInspector(select(state, ap));
    expect(apHtml).toMatch(/data-action="pvid"/);
    expect(apHtml).toMatch(/data-action="untagged"/);
  });

  it('AP inspector has SSID and VLAN controls per ap-mode wireless function (#152)', () => {
    let state = addPreset(initialState, 'access-point');
    const ap = state.topology.devices[0]!.id;
    const html = renderInspector(select(state, ap));
    expect(html).toMatch(/data-action="wireless-ssid"/);
    expect(html).toMatch(/data-action="wireless-vlan"/);
    expect(html).toMatch(/data-fn="wlan"/);
    expect(html).toMatch(/data-action="wireless-ssid"[^>]*value="main"/);
    expect(html).toMatch(/data-action="wireless-vlan"[^>]*value="10"/);
    state = setWirelessAp(state, ap, 'wlan', { ssid: 'guest', vlan: 30 });
    const edited = renderInspector(select(state, ap));
    expect(edited).toMatch(/data-action="wireless-ssid"[^>]*value="guest"/);
    expect(edited).toMatch(/data-action="wireless-vlan"[^>]*value="30"/);
  });

  it('two mesh nodes link wirelessly and guest SSID lands untagged (#148)', () => {
    let state = addPreset(initialState, 'mesh-node');
    state = addPreset(state, 'mesh-node');
    state = addPreset(state, 'host');
    const [m1, m2, h1] = state.topology.devices.map((d) => d.id);
    state = startLink(state, m1!, 'bh');
    state = completeLink(state, m2!, 'bh');
    expect(state.topology.links[0]?.medium).toBe('wireless');
    state = startLink(state, h1!, '1');
    state = completeLink(state, m1!, 'wifi');
    const mesh = state.topology.devices.find((d) => d.id === m1)!;
    const wlan = mesh.functions.find((fn) => fn.kind === 'wireless');
    if (wlan && wlan.kind === 'wireless') wlan.vlan = 30;
    const br = mesh.functions.find((fn) => fn.kind === 'bridging');
    if (br && br.kind === 'bridging') {
      const wifi = br.members.find((m) => m.port === 'wifi');
      if (wifi) {
        wifi.pvid = 30;
        wifi.untaggedVlans = new Set([30]);
      }
    }
    const trace = runTrace(state.topology, { from: h1!, dstIp: '192.168.1.1' });
    expect(trace.requestHops.some((hop) => hop.step === 'ssid-vlan' && hop.vlan === 30)).toBe(true);
    expect(br && br.kind === 'bridging' ? br.canTag : undefined).toBe(false);
  });

  it('a host joining an extender AP side classifies as an ordinary wifi client (#149)', () => {
    let state = addPreset(initialState, 'host');
    state = addPreset(state, 'extender');
    const [h1, ext] = state.topology.devices.map((d) => d.id);
    state = startLink(state, h1!, '1');
    state = completeLink(state, ext!, 'wifi');
    const trace = runTrace(state.topology, { from: h1!, dstIp: '192.168.1.1' });
    const classify = trace.requestHops.find(
      (hop) => hop.device === ext && hop.step === 'ssid-vlan',
    );
    expect(classify?.reasonCode).toBe('ssid-vlan:classified');
    expect(classify?.vlan).toBe(10);
  });

  it('after inspector VLAN 30, a wifi client classifies ssid-vlan as 30 (#152)', () => {
    let state = addPreset(initialState, 'host');
    state = addPreset(state, 'access-point');
    const [h1, ap] = state.topology.devices.map((d) => d.id);
    state = startLink(state, h1!, '1');
    state = completeLink(state, ap!, 'wifi');
    state = setWirelessAp(state, ap!, 'wlan', { vlan: 30 });
    const trace = runTrace(state.topology, { from: h1!, dstIp: '192.168.1.1' });
    const classify = trace.requestHops.find(
      (hop) => hop.device === ap && hop.step === 'ssid-vlan',
    );
    expect(classify?.vlan).toBe(30);
    expect(classify?.reasonCode).toBe('ssid-vlan:classified');
  });

  it('an access port living only in a second bridging function renders its controls (#89)', () => {
    // Import-only shape: palette presets carry one bridging function, but
    // json round-trips many. First-bridge-only lookup rendered this port
    // as nothing; multi-bridge lookup (ADR 0028) makes it editable.
    let state = addPreset(initialState, 'switch');
    const sw = state.topology.devices[0]!.id;
    const chassis = state.topology.devices.find((d) => d.id === sw)!;
    const br = chassis.functions.find((fn) => fn.kind === 'bridging');
    if (br?.kind !== 'bridging') throw new Error('expected bridging');
    const secondBridge = {
      ...br,
      id: 'br2',
      members: br.members.filter((m) => m.port === '3'),
    };
    br.members = br.members.filter((m) => m.port !== '3');
    chassis.functions = [...chassis.functions, secondBridge];
    const html = renderInspector(select(state, sw));
    expect(html).toMatch(/<fieldset class="port"><legend>Port 3<\/legend>/);
    expect(html).toMatch(/data-action="pvid"/);
  });

  it('a port in two bridges resolves its member from the first bridging function (#89 identity pin)', () => {
    // First match in functions[] order is canonical for member identity
    // (ADR 0028): edits land in the first bridge that carries the port.
    let state = addPreset(initialState, 'switch');
    const sw = state.topology.devices[0]!.id;
    const chassis = state.topology.devices.find((d) => d.id === sw)!;
    const br = chassis.functions.find((fn) => fn.kind === 'bridging');
    if (br?.kind !== 'bridging') throw new Error('expected bridging');
    const shadowBridge = {
      ...br,
      id: 'br2',
      members: [{ ...br.members[0]!, pvid: 99 }],
    };
    chassis.functions = [...chassis.functions, shadowBridge];
    state = setPvid(state, sw, '1', 42);
    // The update is immutable - re-read from the NEW state.
    const updated = state.topology.devices.find((d) => d.id === sw)!;
    const bridges = updated.functions.filter((fn) => fn.kind === 'bridging');
    const first = bridges[0]!.members.find((m) => m.port === '1')!;
    const shadow = bridges[1]!.members.find((m) => m.port === '1')!;
    expect(first.pvid).toBe(42);
    expect(shadow.pvid).toBe(99);
    // Render-side identity: the DOM shows the FIRST bridge's member
    // value, never the shadow bridge's.
    const html = renderInspector(select(state, sw));
    expect(html).toMatch(/data-action="pvid"[^>]*value="42"/);
    expect(html).not.toMatch(/data-action="pvid"[^>]*value="99"/);
  });

  it('a two-bridge chassis suppresses the SVI controls when the SVI port sits only in the second bridge (#87)', () => {
    // Import-only shape (#87): a chassis whose routing function is SVI-
    // attached via a SECOND bridging function. The pre-fix predicate read
    // only the first bridging function (functions.find shape), so this
    // topology rendered the generic iface-vlan control again and reopened
    // the #83 desync path. Not reachable from the shipped palette - every
    // preset carries at most one bridging function - so the chassis is
    // mutated directly, like the cycle-3 test above.
    let state = addPreset(initialState, 'l3-switch');
    const l3s = state.topology.devices[0]!.id;
    const chassis = state.topology.devices.find((d) => d.id === l3s)!;
    // Second bridge carrying ONLY the SVI ports as members: svi10/svi20 are
    // members of the second bridging function, never of the first.
    const br = chassis.functions.find((fn) => fn.kind === 'bridging');
    if (br?.kind !== 'bridging') throw new Error('expected bridging');
    const secondBridge = {
      ...br,
      id: 'br2',
      members: br.members.filter((m) => m.port.startsWith('svi')),
    };
    // First bridge keeps every member EXCEPT the SVI ports.
    br.members = br.members.filter((m) => !m.port.startsWith('svi'));
    chassis.functions = [...chassis.functions, secondBridge];
    // Both internal edges exist, so walk.ts sviBridgeMember finds the
    // second bridge - matching the engine-side semantics the UI mirrors.
    chassis.internal = [
      ...chassis.internal,
      { from: 'rt', to: 'br2' },
    ];
    const html = renderInspector(select(state, l3s));
    // Inspector half: no generic iface-vlan control on either SVI.
    expect(html).not.toMatch(/data-action="iface-vlan"[^>]*data-iface="svi10"/);
    expect(html).not.toMatch(/data-action="iface-vlan"[^>]*data-iface="svi20"/);
    expect(html).not.toMatch(/VLAN \(svi10\)/);
    expect(html).not.toMatch(/VLAN \(svi20\)/);
    // Port-controls half: no PVID/untagged/tagged fieldset on either SVI
    // port - the access ports keep theirs.
    for (const svi of ['svi10', 'svi20']) {
      const fieldset = new RegExp(`<fieldset class="port"><legend>Port ${svi}</legend>`);
      expect(html).not.toMatch(fieldset);
    }
    expect(html).toMatch(/<fieldset class="port"><legend>Port 1<\/legend>/);
    expect(html).toMatch(/data-action="pvid"/);
  });

  it('a placed L3 switch routes between two cabled hosts (issue #73 done-when)', () => {
    let state = initialState;
    state = addPreset(state, 'l3-switch');
    state = addPreset(state, 'host');
    state = addPreset(state, 'host');
    const [l3s, h1, h2] = state.topology.devices.map((d) => d.id);
    // Host 1 on access port 1 (VLAN 10), host 2 on access port 2 (VLAN 20):
    // placing the box is not enough — the access ports must be assigned to
    // the SVI VLANs, which is the real L3-switch workflow.
    state = startLink(state, h1!, '1');
    state = completeLink(state, l3s!, '1');
    state = startLink(state, h2!, '1');
    state = completeLink(state, l3s!, '2');
    state = setPvid(state, l3s!, '1', 10);
    state = setUntaggedVlans(state, l3s!, '1', [10]);
    state = setPvid(state, l3s!, '2', 20);
    state = setUntaggedVlans(state, l3s!, '2', [20]);
    state = setHostAddress(state, h1!, {
      ip: '192.168.10.10',
      prefix: 24,
      gateway: '192.168.10.1',
    });
    state = setHostAddress(state, h2!, {
      ip: '192.168.20.20',
      prefix: 24,
      gateway: '192.168.20.1',
    });
    const trace = runTrace(state.topology, {
      from: h1!,
      dstIp: '192.168.20.20',
    });
    const html = renderTrace(trace);
    expect(html).toMatch(/route-lookup/);
    expect(html).toMatch(/delivered at .+ \(delivery\)/);
  });

  it('routing inspector has add/remove firewall rule controls (#151)', () => {
    let state = addPreset(initialState, 'router');
    const rtr = state.topology.devices[0]!.id;
    const empty = renderInspector(select(state, rtr));
    expect(empty).toMatch(/data-action="firewall-add"/);
    expect(empty).not.toMatch(/data-action="firewall-remove"/);
    state = addFirewallRule(state, rtr, { from: 20, to: 10, action: 'deny' });
    const html = renderInspector(select(state, rtr));
    expect(html).toMatch(/data-action="firewall-from"/);
    expect(html).toMatch(/data-action="firewall-to"/);
    expect(html).toMatch(/data-action="firewall-action"/);
    expect(html).toMatch(/data-action="firewall-remove"/);
    expect(html).toMatch(/value="20"/);
    expect(html).toMatch(/value="10"/);
    expect(html).toMatch(/<option value="deny" selected>/);
  });

  it('deny VLAN20→VLAN10 from the inspector drops the ICMP reply at firewall (#151)', () => {
    let state = initialState;
    state = addPreset(state, 'l3-switch');
    state = addPreset(state, 'host');
    state = addPreset(state, 'host');
    const [l3s, h1, h2] = state.topology.devices.map((d) => d.id);
    state = startLink(state, h1!, '1');
    state = completeLink(state, l3s!, '1');
    state = startLink(state, h2!, '1');
    state = completeLink(state, l3s!, '2');
    state = setPvid(state, l3s!, '1', 10);
    state = setUntaggedVlans(state, l3s!, '1', [10]);
    state = setPvid(state, l3s!, '2', 20);
    state = setUntaggedVlans(state, l3s!, '2', [20]);
    state = setHostAddress(state, h1!, {
      ip: '192.168.10.10',
      prefix: 24,
      gateway: '192.168.10.1',
    });
    state = setHostAddress(state, h2!, {
      ip: '192.168.20.20',
      prefix: 24,
      gateway: '192.168.20.1',
    });
    state = addFirewallRule(state, l3s!, { from: 20, to: 10, action: 'deny' });
    const trace = runTrace(state.topology, {
      from: h1!,
      dstIp: '192.168.20.20',
    });
    const drop = trace.replyHops.find((hop) => hop.step === 'firewall');
    expect(drop?.reasonCode).toBe('firewall:dropped');
    expect(drop?.action).toBe('dropped');
    expect(drop?.reason).toBe(drop ? drop.reason : '');
    expect(trace.flowNotes.some((line) =>
      line.includes('ICMP reached VLAN 20') && line.includes('VLAN20 -> VLAN10 deny'),
    )).toBe(true);
  });
});

describe('trace panel', () => {
  it('renders warnings, request lines and notices, without a verdict', () => {
    let state = initialState;
    state = addPreset(state, 'host');
    state = addPreset(state, 'switch');
    state = addPreset(state, 'host');
    const [h1, sw, h2] = state.topology.devices.map((d) => d.id);
    state = startLink(state, h1!, '1');
    state = completeLink(state, sw!, '1');
    state = startLink(state, sw!, '2');
    state = completeLink(state, h2!, '1');
    const lastIp = state.topology.devices[2]!.ip!;
    const trace = runTrace(state.topology, { from: h1!, dstIp: lastIp });
    const html = renderTrace(trace);
    expect(html).toMatch(new RegExp(COLD_TRACE_NOTICE.slice(0, 20)));
    expect(html).toMatch(/delivered at .+ \(delivery\)/);
    // ADR 0002: the trace is the answer; no summary verdict line.
    expect(html).not.toMatch(/Outcome:/);
    // No verdict: the panel reports the outcome, it does not judge the network.
    expect(html).not.toMatch(/\b(OK|PASS|SUCCESS|GOOD)\b/);
  });

  it('highlights the active hop sentence in lockstep with the cursor (#107)', () => {
    let state = initialState;
    state = addPreset(state, 'host');
    state = addPreset(state, 'switch');
    state = addPreset(state, 'host');
    const [h1, sw, h2] = state.topology.devices.map((d) => d.id);
    state = startLink(state, h1!, '1');
    state = completeLink(state, sw!, '1');
    state = startLink(state, sw!, '2');
    state = completeLink(state, h2!, '1');
    const lastIp = state.topology.devices[2]!.ip!;
    const trace = runTrace(state.topology, { from: h1!, dstIp: lastIp });
    const html = renderTrace(trace, 0);
    expect(html).toMatch(/data-hop-index="0"[^>]*class="active"|class="active"[^>]*data-hop-index="0"/);
    expect(html).toContain(trace.requestHops[0]!.reason);
    expect(html).not.toMatch(/\b(Success|Fail)\b/);
    expect(html).toMatch(/timers are not modelled/i);
  });
});

describe('renderLinks & inspector unlink (#175)', () => {
  it('renderLinks shows empty hint when there are no links', () => {
    expect(renderLinks(initialState)).toBe('<p class="hint">No links yet.</p>');
  });

  it('renderLinks renders Unlink buttons and HTML-escapes hostile link ids', () => {
    let state = addPreset(initialState, 'host');
    state = addPreset(state, 'switch');
    const [h1, sw] = state.topology.devices.map((d) => d.id);
    state = startLink(state, h1!, '1');
    state = completeLink(state, sw!, '1');
    const hostileId = 'l"1<x>';
    state = {
      ...state,
      topology: {
        ...state.topology,
        links: [{ ...state.topology.links[0]!, id: hostileId }],
      },
    };
    const html = renderLinks(state);
    expect(html).toBe(
      `<ul class="link-list">\n` +
        `<li>${h1}:1 &mdash; ${sw}:1 (wired) ` +
        `<button type="button" data-action="set-link-up" data-link="l&quot;1&lt;x&gt;" data-link-index="0" data-link-up="false">Set down</button> ` +
        `<button type="button" data-action="unlink" data-link="l&quot;1&lt;x&gt;" data-link-index="0">Unlink</button></li>\n` +
        `</ul>`,
    );
  });

  it('renderInspector shows Linked ports with Unlink when cabled and omits it when uncabled or after removeLink', () => {
    let state = addPreset(initialState, 'host');
    state = addPreset(state, 'switch');
    const [h1, sw] = state.topology.devices.map((d) => d.id);
    // Uncabled: no linked-ports fieldset
    expect(renderInspector(select(state, h1!))).not.toMatch(/linked-ports/);
    expect(renderInspector(select(state, sw!))).not.toMatch(/data-action="unlink"/);

    state = startLink(state, h1!, '1');
    state = completeLink(state, sw!, '2');
    const linkId = state.topology.links[0]!.id;

    // Selected device is endpoint a (host)
    const hostHtml = renderInspector(select(state, h1!));
    expect(hostHtml).toContain(
      `<fieldset class="linked-ports"><legend>Linked ports</legend>\n` +
        `<button type="button" data-action="set-link-up" data-link="${linkId}" data-link-index="0" data-link-up="false">Set down (1 &mdash; ${sw}:2)</button>\n` +
        `<button type="button" data-action="unlink" data-link="${linkId}" data-link-index="0">Unlink (1 &mdash; ${sw}:2)</button>\n` +
        `</fieldset>`,
    );

    // Selected device is endpoint b (switch)
    const swHtml = renderInspector(select(state, sw!));
    expect(swHtml).toContain(
      `<fieldset class="linked-ports"><legend>Linked ports</legend>\n` +
        `<button type="button" data-action="set-link-up" data-link="${linkId}" data-link-index="0" data-link-up="false">Set down (2 &mdash; ${h1}:1)</button>\n` +
        `<button type="button" data-action="unlink" data-link="${linkId}" data-link-index="0">Unlink (2 &mdash; ${h1}:1)</button>\n` +
        `</fieldset>`,
    );

    // After removeLink: omitted again
    state = removeLink(state, linkId);
    expect(renderInspector(select(state, h1!))).not.toMatch(/linked-ports/);
    expect(renderInspector(select(state, sw!))).not.toMatch(/linked-ports/);
  });

  it('renderInspector renders exactly one Unlink button for a self-loop link', () => {
    let state = addPreset(initialState, 'switch');
    const sw = state.topology.devices[0]!.id;
    state = {
      ...state,
      topology: {
        ...state.topology,
        links: [
          {
            id: 'l-self',
            a: { device: sw, port: '1' },
            b: { device: sw, port: '2' },
            medium: 'wired',
          },
        ],
      },
    };
    const html = renderInspector(select(state, sw));
    const matches = html.match(/data-action="unlink"/g) ?? [];
    expect(matches).toHaveLength(1);
    expect(html).toContain(
      `<button type="button" data-action="unlink" data-link="l-self" data-link-index="0">Unlink (1 &mdash; ${sw}:2)</button>`,
    );
  });

  it('emits original topology link indices for duplicate link ids in both renderLinks and renderInspector', () => {
    let state = addPreset(initialState, 'switch');
    state = addPreset(state, 'host');
    state = addPreset(state, 'host');
    const [sw, h1, h2] = state.topology.devices.map((d) => d.id);
    state = {
      ...state,
      topology: {
        ...state.topology,
        links: [
          {
            id: 'dup',
            a: { device: h1!, port: '1' },
            b: { device: sw!, port: '1' },
            medium: 'wired',
          },
          {
            id: 'dup',
            a: { device: h2!, port: '1' },
            b: { device: sw!, port: '2' },
            medium: 'wired',
          },
        ],
      },
    };

    const linksHtml = renderLinks(state);
    expect(linksHtml).toContain(
      `<button type="button" data-action="unlink" data-link="dup" data-link-index="0">Unlink</button>`,
    );
    expect(linksHtml).toContain(
      `<button type="button" data-action="unlink" data-link="dup" data-link-index="1">Unlink</button>`,
    );

    // For h2, link at topology.links[0] is non-incident, so its incident link
    // must still carry its original topology index 1.
    const h2Html = renderInspector(select(state, h2!));
    expect(h2Html).toContain(
      `<button type="button" data-action="unlink" data-link="dup" data-link-index="1">Unlink (1 &mdash; ${sw}:2)</button>`,
    );
  });

  it('renders unlink buttons with empty data-link and valid data-link-index for empty-string link ids', () => {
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

    expect(renderLinks(state)).toContain(
      `<button type="button" data-action="unlink" data-link="" data-link-index="0">Unlink</button>`,
    );
    expect(renderInspector(select(state, h1!))).toContain(
      `<button type="button" data-action="unlink" data-link="" data-link-index="0">Unlink (1 &mdash; ${sw}:1)</button>`,
    );
  });
});

describe('renderLinks & inspector set-link-up (#178)', () => {
  const forbidden = /\b(offline|wan down|interface down|failover state)\b/i;

  it('toggles Set down -> Set up and (medium, down) in renderLinks and renderInspector', () => {
    let state = addPreset(initialState, 'host');
    state = addPreset(state, 'switch');
    const [h1, sw] = state.topology.devices.map((d) => d.id);
    state = startLink(state, h1!, '1');
    state = completeLink(state, sw!, '2');
    const linkId = state.topology.links[0]!.id;

    // Up state
    const upLinks = renderLinks(state);
    expect(upLinks).toContain(`(wired)`);
    expect(upLinks).not.toContain(`(wired, down)`);
    expect(upLinks).toContain(
      `<button type="button" data-action="set-link-up" data-link="${linkId}" data-link-index="0" data-link-up="false">Set down</button>`,
    );
    expect(upLinks).not.toMatch(forbidden);

    const upInsp = renderInspector(select(state, h1!));
    expect(upInsp).toContain(
      `<button type="button" data-action="set-link-up" data-link="${linkId}" data-link-index="0" data-link-up="false">Set down (1 &mdash; ${sw}:2)</button>`,
    );
    expect(upInsp).not.toMatch(forbidden);

    // Down state
    const downState = setLinkUp(state, linkId, false);
    const downLinks = renderLinks(downState);
    expect(downLinks).toContain(`(wired, down)`);
    expect(downLinks).toContain(
      `<button type="button" data-action="set-link-up" data-link="${linkId}" data-link-index="0" data-link-up="true">Set up</button>`,
    );
    expect(downLinks).not.toMatch(forbidden);

    const downInsp = renderInspector(select(downState, h1!));
    expect(downInsp).toContain(
      `<button type="button" data-action="set-link-up" data-link="${linkId}" data-link-index="0" data-link-up="true">Set up (1 &mdash; ${sw}:2, down)</button>`,
    );
    expect(downInsp).not.toMatch(forbidden);
  });

  it('shows (wireless, down) for a down wireless link and escapes hostile link ids', () => {
    let state = addPreset(initialState, 'access-point');
    state = addPreset(state, 'host');
    const [ap, h1] = state.topology.devices.map((d) => d.id);
    state = startLink(state, ap!, 'wifi');
    state = completeLink(state, h1!, '1');
    const hostileId = 'w"1<x>';
    state = {
      ...state,
      topology: {
        ...state.topology,
        links: [{ ...state.topology.links[0]!, id: hostileId, up: false }],
      },
    };
    const html = renderLinks(state);
    expect(html).toContain(`(wireless, down)`);
    expect(html).toContain(
      `<button type="button" data-action="set-link-up" data-link="w&quot;1&lt;x&gt;" data-link-index="0" data-link-up="true">Set up</button>`,
    );
    expect(html).not.toMatch(forbidden);
  });

  it('renders exactly one set-link-up button for a self-loop in renderInspector', () => {
    let state = addPreset(initialState, 'switch');
    const sw = state.topology.devices[0]!.id;
    state = {
      ...state,
      topology: {
        ...state.topology,
        links: [
          {
            id: 'l-self',
            a: { device: sw, port: '1' },
            b: { device: sw, port: '2' },
            medium: 'wired',
          },
        ],
      },
    };
    const upHtml = renderInspector(select(state, sw));
    expect(upHtml.match(/data-action="set-link-up"/g) ?? []).toHaveLength(1);
    expect(upHtml).toContain(
      `<button type="button" data-action="set-link-up" data-link="l-self" data-link-index="0" data-link-up="false">Set down (1 &mdash; ${sw}:2)</button>`,
    );

    const downHtml = renderInspector(select(setLinkUp(state, 'l-self', false), sw));
    expect(downHtml.match(/data-action="set-link-up"/g) ?? []).toHaveLength(1);
    expect(downHtml).toContain(
      `<button type="button" data-action="set-link-up" data-link="l-self" data-link-index="0" data-link-up="true">Set up (1 &mdash; ${sw}:2, down)</button>`,
    );
  });
});

describe('inspector STP toggle (#181)', () => {
  it('managed switch renders checked stp-on and stp-priority, hides stp-priority when off, and restores both when on', () => {
    let state = addPreset(initialState, 'switch');
    const sw = state.topology.devices[0]!.id;

    const onHtml = renderInspector(select(state, sw));
    expect(onHtml).toContain('<label>STP <input type="checkbox" data-action="stp-on" checked></label>');
    expect(onHtml).toContain('data-action="stp-priority"');

    const offState = setStpOn(state, sw, false);
    const offHtml = renderInspector(select(offState, sw));
    expect(offHtml).toContain('<label>STP <input type="checkbox" data-action="stp-on"></label>');
    expect(offHtml).not.toContain('data-action="stp-priority"');

    const restoredState = setStpOn(offState, sw, true);
    const restoredHtml = renderInspector(select(restoredState, sw));
    expect(restoredHtml).toContain('<label>STP <input type="checkbox" data-action="stp-on" checked></label>');
    expect(restoredHtml).toContain('data-action="stp-priority"');
  });

  it('unmanaged switch and host render neither stp-on nor stp-priority', () => {
    let state = addPreset(initialState, 'unmanaged-switch');
    state = addPreset(state, 'host');
    const [unm, host] = state.topology.devices.map((d) => d.id);

    const unmHtml = renderInspector(select(state, unm!));
    expect(unmHtml).not.toContain('data-action="stp-on"');
    expect(unmHtml).not.toContain('data-action="stp-priority"');

    const hostHtml = renderInspector(select(state, host!));
    expect(hostHtml).not.toContain('data-action="stp-on"');
    expect(hostHtml).not.toContain('data-action="stp-priority"');

    // Capability-only visibility: even a malformed chassis with an stp function
    // but no VLAN-aware bridge renders neither stp-on nor stp-priority.
    const malformedState = {
      ...state,
      topology: {
        ...state.topology,
        devices: state.topology.devices.map((d) =>
          d.id === unm
            ? {
                ...d,
                functions: [
                  ...d.functions,
                  {
                    kind: 'stp' as const,
                    id: 'stp',
                    bridge: 'br',
                    priority: 32768,
                    baseMac: '02:00:00:00:99:00',
                    state: new Map(),
                  },
                ],
              }
            : d,
        ),
      },
    };
    const malformedHtml = renderInspector(select(malformedState, unm!));
    expect(malformedHtml).not.toContain('data-action="stp-on"');
    expect(malformedHtml).not.toContain('data-action="stp-priority"');
  });
});

describe('inspector wireless (mesh/client/ap) & radio channel (#183)', () => {
  const forbiddenRf = /\b(interference|coverage|power|rssi|throughput|phyRate|airtime)\b/i;

  it('renders radio-config and ssid-map with mode for access-point, mesh-node, and extender, and omits radio-config when radios is empty', () => {
    let state = addPreset(initialState, 'access-point');
    state = addPreset(state, 'mesh-node');
    state = addPreset(state, 'extender');
    state = addPreset(state, 'host');
    const [ap, mesh, ext, host] = state.topology.devices.map((d) => d.id);

    // access-point
    const apWithCh = setRadioChannel(state, ap!, 'radio0', 36);
    const apHtml = renderInspector(select(apWithCh, ap!));
    expect(apHtml).toContain(
      '<fieldset class="radio-config"><legend>Radio (radio0, 5 GHz)</legend><label>Channel <input type="number" min="1" step="1" data-action="radio-channel" data-radio="radio0" value="36"></label><button type="button" data-action="wireless-add" data-radio="radio0">Add SSID</button></fieldset>',
    );
    expect(apHtml).toContain('<fieldset class="ssid-map"><legend>SSID (wlan, ap)</legend>');
    expect(apHtml.indexOf('class="radio-config"')).toBeLessThan(apHtml.indexOf('class="ssid-map"'));
    expect(apHtml).not.toMatch(forbiddenRf);

    // mesh-node
    const meshEdited = setWireless(state, mesh!, 'wlan', { ssid: 'guest', vlan: 30 });
    const meshHtml = renderInspector(select(meshEdited, mesh!));
    expect(meshHtml).toContain(
      '<fieldset class="radio-config"><legend>Radio (radio0, 5 GHz)</legend><label>Channel <input type="number" min="1" step="1" data-action="radio-channel" data-radio="radio0" value=""></label></fieldset>',
    );
    expect(meshHtml).toContain('<fieldset class="ssid-map"><legend>SSID (wlan, mesh)</legend>');
    expect(meshHtml).toContain('data-action="wireless-ssid" data-fn="wlan" value="guest"');
    expect(meshHtml).toContain('data-action="wireless-vlan" data-fn="wlan" value="30"');
    expect(meshHtml).not.toMatch(forbiddenRf);

    // extender: one radio + ap and client SSID fieldsets
    const extHtml = renderInspector(select(state, ext!));
    expect(extHtml.match(/class="radio-config"/g) ?? []).toHaveLength(1);
    expect(extHtml).toContain('<legend>Radio (radio0, 5 GHz)</legend>');
    expect(extHtml).toContain('<legend>SSID (wlan-ap, ap)</legend>');
    expect(extHtml).toContain('<legend>SSID (wlan-sta, client)</legend>');
    expect(extHtml).toContain('data-action="wireless-ssid" data-fn="wlan-ap"');
    expect(extHtml).toContain('data-action="wireless-ssid" data-fn="wlan-sta"');
    expect(extHtml).not.toMatch(forbiddenRf);

    // host (radios: []) omits radio-config and ssid-map
    const hostHtml = renderInspector(select(state, host!));
    expect(hostHtml).not.toContain('radio-config');
    expect(hostHtml).not.toContain('data-action="radio-channel"');
    expect(hostHtml).not.toContain('ssid-map');
  });

  it('escapes hostile radio.id, fn.id, and fn.ssid in rendered inspector HTML', () => {
    let state = addPreset(initialState, 'mesh-node');
    const meshId = state.topology.devices[0]!.id;
    state = {
      ...state,
      topology: {
        ...state.topology,
        devices: state.topology.devices.map((d) =>
          d.id === meshId
            ? {
                ...d,
                radios: [{ id: 'r"<0>', band: '5' as const, channel: 44 }],
                functions: d.functions.map((fn) =>
                  fn.kind === 'wireless'
                    ? { ...fn, id: 'fn"<a>', radio: 'r"<0>', ssid: 's"<b>&c' }
                    : fn,
                ),
              }
            : d,
        ),
      },
    };
    const html = renderInspector(select(state, meshId));
    expect(html).toContain('<legend>Radio (r&quot;&lt;0&gt;, 5 GHz)</legend>');
    expect(html).toContain('data-radio="r&quot;&lt;0&gt;"');
    expect(html).toContain('<legend>SSID (fn&quot;&lt;a&gt;, mesh)</legend>');
    expect(html).toContain('data-fn="fn&quot;&lt;a&gt;"');
    expect(html).toContain('value="s&quot;&lt;b&gt;&amp;c"');
    expect(html).not.toMatch(forbiddenRf);
  });
});

describe('inspector multi-SSID add/remove controls (#185)', () => {
  const forbiddenRf = /\b(interference|coverage|power|rssi|throughput|phyRate|airtime)\b/i;

  it('shows Add SSID on access-point and extender, omits it on mesh-node and host, and gates Remove SSID on >= 2 ap SSIDs on that radio', () => {
    let state = addPreset(initialState, 'access-point');
    state = addPreset(state, 'extender');
    state = addPreset(state, 'mesh-node');
    state = addPreset(state, 'host');
    const [ap, ext, mesh, host] = state.topology.devices.map((d) => d.id);

    // access-point with 1 ap SSID: Add SSID present, Remove SSID absent
    const ap1Html = renderInspector(select(state, ap!));
    expect(ap1Html).toContain(
      '<button type="button" data-action="wireless-add" data-radio="radio0">Add SSID</button></fieldset>',
    );
    expect(ap1Html).not.toContain('data-action="wireless-remove"');
    expect(ap1Html).not.toMatch(forbiddenRf);

    // extender with 1 ap SSID + 1 client SSID: Add SSID present, Remove SSID absent
    const ext1Html = renderInspector(select(state, ext!));
    expect(ext1Html).toContain(
      '<button type="button" data-action="wireless-add" data-radio="radio0">Add SSID</button></fieldset>',
    );
    expect(ext1Html).not.toContain('data-action="wireless-remove"');
    expect(ext1Html).not.toMatch(forbiddenRf);

    // mesh-node and host: neither Add SSID nor Remove SSID
    const meshHtml = renderInspector(select(state, mesh!));
    expect(meshHtml).not.toContain('data-action="wireless-add"');
    expect(meshHtml).not.toContain('data-action="wireless-remove"');
    const hostHtml = renderInspector(select(state, host!));
    expect(hostHtml).not.toContain('data-action="wireless-add"');
    expect(hostHtml).not.toContain('data-action="wireless-remove"');

    // Add a second ap SSID on access-point -> Remove SSID appears on both ap SSIDs
    const ap2State = addWirelessAp(state, ap!);
    const ap2Html = renderInspector(select(ap2State, ap!));
    expect(ap2Html).toContain(
      '<button type="button" data-action="wireless-remove" data-fn="wlan">Remove SSID</button></fieldset>',
    );
    expect(ap2Html).toContain(
      '<button type="button" data-action="wireless-remove" data-fn="wlan2">Remove SSID</button></fieldset>',
    );
    expect(ap2Html).not.toMatch(forbiddenRf);

    // Remove back down to 1 ap SSID -> Remove SSID disappears again
    const apBackHtml = renderInspector(select(removeWirelessAp(ap2State, ap!, 'wlan2'), ap!));
    expect(apBackHtml).not.toContain('data-action="wireless-remove"');

    // Add a second ap SSID on extender -> Remove SSID appears on both ap SSIDs, NEVER on client wlan-sta
    const ext2State = addWirelessAp(state, ext!);
    const ext2Html = renderInspector(select(ext2State, ext!));
    expect(ext2Html).toContain(
      '<button type="button" data-action="wireless-remove" data-fn="wlan-ap">Remove SSID</button></fieldset>',
    );
    expect(ext2Html).toContain(
      '<button type="button" data-action="wireless-remove" data-fn="wlan2">Remove SSID</button></fieldset>',
    );
    expect(ext2Html).not.toContain('data-fn="wlan-sta">Remove SSID');
    expect(ext2Html).not.toMatch(forbiddenRf);
  });

  it('escapes hostile radio.id and fn.id on Add SSID and Remove SSID buttons', () => {
    let state = addPreset(initialState, 'access-point');
    const apId = state.topology.devices[0]!.id;
    state = addWirelessAp(state, apId);
    state = {
      ...state,
      topology: {
        ...state.topology,
        devices: state.topology.devices.map((d) =>
          d.id === apId
            ? {
                ...d,
                radios: [{ id: 'r"<0>', band: '5' as const }],
                functions: d.functions.map((fn) =>
                  fn.kind === 'wireless'
                    ? { ...fn, id: fn.id === 'wlan' ? 'w"<1>' : 'w"<2>', radio: 'r"<0>' }
                    : fn,
                ),
              }
            : d,
        ),
      },
    };
    const html = renderInspector(select(state, apId));
    expect(html).toContain(
      '<button type="button" data-action="wireless-add" data-radio="r&quot;&lt;0&gt;">Add SSID</button></fieldset>',
    );
    expect(html).toContain(
      '<button type="button" data-action="wireless-remove" data-fn="w&quot;&lt;1&gt;">Remove SSID</button></fieldset>',
    );
    expect(html).toContain(
      '<button type="button" data-action="wireless-remove" data-fn="w&quot;&lt;2&gt;">Remove SSID</button></fieldset>',
    );
    expect(html).not.toMatch(forbiddenRf);
  });
});
