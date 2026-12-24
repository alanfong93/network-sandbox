import { describe, expect, it } from 'vitest';
import { addPreset, addWirelessAp, completeLink, initialState, setHostAddress, setLinkUp, setPortMode, setPvid, setRouterIfaceVlan, setRouterPortCount, setStpOn, setTaggedVlans, setUntaggedVlans, setWireless, startLink } from './state';
import { COLD_TRACE_NOTICE, NO_TIMERS_NOTICE, runTrace } from './trace';

function twoHostsOnASwitch() {
  let state = initialState;
  state = addPreset(state, 'host');
  state = addPreset(state, 'switch');
  state = addPreset(state, 'host');
  const [h1, sw, h2] = state.topology.devices.map((d) => d.id);
  state = startLink(state, h1!);
  state = completeLink(state, sw!);
  state = startLink(state, sw!);
  state = completeLink(state, h2!);
  const first = state.topology.devices[0]!;
  const last = state.topology.devices[2]!;
  return { state, h1: h1!, h2: h2!, firstIp: first.ip!, lastIp: last.ip! };
}

describe('trace', () => {
  it('a frame between two placed hosts round-trips and renders format() sentences', () => {
    const { state, h1, firstIp, lastIp } = twoHostsOnASwitch();
    const trace = runTrace(state.topology, { from: h1, dstIp: lastIp });
    expect(trace.outcome).toBe('round-trip');
    expect(trace.request.length).toBeGreaterThan(0);
    // The engine's own format() sentence for the delivery hop (ADR 0001:
    // the UI renders engine sentences, it does not re-derive them).
    expect(trace.request[trace.request.length - 1]).toMatch(
      /delivered at .+ \(delivery\)/,
    );
    expect(trace.reply.length).toBeGreaterThan(0);
    for (const line of [...trace.request, ...trace.reply]) {
      expect(line.length).toBeGreaterThan(0);
    }
    expect(firstIp).toBeTruthy();
  });

  it('the sender leads its own request and reply sections (#123)', () => {
    const { state, h1, lastIp } = twoHostsOnASwitch();
    const trace = runTrace(state.topology, { from: h1, dstIp: lastIp });
    expect(trace.request[0]).toMatch(new RegExp(`^sent from ${h1} port 1`));
    expect(trace.reply[0]).toMatch(new RegExp(`^sent from .+ port 1`));
  });

  it('a name send shows one origin line per walk - query then echo (#123 x #126)', () => {
    let state = initialState;
    state = addPreset(state, 'host');
    state = addPreset(state, 'resolver');
    state = addPreset(state, 'switch');
    const [h1, dns, sw] = state.topology.devices.map((d) => d.id);
    state = startLink(state, h1!, '1');
    state = completeLink(state, sw!, '1');
    state = startLink(state, sw!, '2');
    state = completeLink(state, dns!, '1');
    // The resolver is the host's advertised resolver and holds the record.
    state = {
      ...state,
      topology: {
        ...state.topology,
        devices: state.topology.devices.map((device) =>
          device.id === h1
            ? { ...device, resolver: state.topology.devices.find((d) => d.id === dns)!.ip! }
            : device,
        ),
      },
    };
    const trace = runTrace(state.topology, { from: h1!, dstName: 'google.com' });
    expect(trace.outcome).toBe('request-failed');
    // Two walks, each led by its own origin line naming the same sender.
    const origins = trace.request.filter((line) => /^sent from /.test(line));
    expect(origins.length).toBe(2);
    expect(trace.request[0]).toMatch(new RegExp(`^sent from ${h1} port 1`));
  });

  it('the cold-trace notice is visible (ADR 0010)', () => {
    const { state, h1, lastIp } = twoHostsOnASwitch();
    const trace = runTrace(state.topology, { from: h1, dstIp: lastIp });
    expect(trace.notices.join('\n')).toMatch(/every trace starts cold/i);
    expect(COLD_TRACE_NOTICE).toMatch(/arp/i);
  });

  it('the no-timers notice is visible (SPEC: not modelled: timers)', () => {
    const { state, h1, lastIp } = twoHostsOnASwitch();
    const trace = runTrace(state.topology, { from: h1, dstIp: lastIp });
    expect(trace.notices.join('\n')).toMatch(/timers are not modelled/i);
    expect(NO_TIMERS_NOTICE.length).toBeGreaterThan(0);
  });

  it('two parallel trunks between stp bridges owe the single-instance warning (ADR 0011)', () => {
    let state = initialState;
    state = addPreset(state, 'switch');
    state = addPreset(state, 'switch');
    const [sw1, sw2] = state.topology.devices.map((d) => d.id);
    state = startLink(state, sw1!);
    state = completeLink(state, sw2!);
    state = startLink(state, sw1!);
    state = completeLink(state, sw2!);
    for (const port of ['1', '2']) {
      state = setPortMode(state, sw1!, port, 'trunk');
      state = setTaggedVlans(state, sw1!, port, [10, 20]);
      state = setPortMode(state, sw2!, port, 'trunk');
      state = setTaggedVlans(state, sw2!, port, [10, 20]);
    }
    const trace = runTrace(state.topology, {
      from: state.topology.devices[0]!.id,
      dstIp: '192.168.1.1',
    });
    expect(trace.warnings).toHaveLength(1);
    expect(trace.warnings[0]).toMatch(/one spanning tree/);
  });

  it('one link between two switches fires no warning', () => {
    let state = initialState;
    state = addPreset(state, 'switch');
    state = addPreset(state, 'switch');
    const [sw1, sw2] = state.topology.devices.map((d) => d.id);
    state = startLink(state, sw1!);
    state = completeLink(state, sw2!);
    const trace = runTrace(state.topology, {
      from: sw1!,
      dstIp: '192.168.1.1',
    });
    expect(trace.warnings).toHaveLength(0);
  });

  it('a DHCP DISCOVER from a host on a serverless VLAN shows the flooded walk, no OFFER (row 8 shape, #82)', () => {
    let state = initialState;
    state = addPreset(state, 'host');
    state = addPreset(state, 'switch');
    state = addPreset(state, 'host');
    const [h1, sw, h2] = state.topology.devices.map((d) => d.id);
    state = startLink(state, h1!);
    state = completeLink(state, sw!);
    state = startLink(state, sw!);
    state = completeLink(state, h2!);
    // No dhcp-server anywhere: the DISCOVER floods and nothing answers.
    const trace = runTrace(state.topology, { from: h1!, kind: 'dhcp-discover' });
    expect(trace.request.length).toBeGreaterThan(0);
    expect(trace.request.some((line) => line.match(/flood/i))).toBe(true);
    expect(trace.request.some((line) => line.match(/offer/i))).toBe(false);
    // No ARP leg: a DISCOVER is broadcast (needsArp false, src/send.ts).
    expect(trace.request.some((line) => line.match(/arp/i))).toBe(false);
    // The DISCOVER-specific cold notice names MAC tables, not the ARP
    // exchange that does not run here (ADR 0010 honesty).
    expect(trace.notices.join('\n')).toMatch(/mac tables/i);
    expect(trace.notices.join('\n')).not.toMatch(/arp exchange below/i);
    // Request-only trace: a DISCOVER is broadcast, there is no ICMP reply
    // leg to render (flow.ts early-returns for non-ICMP payloads).
    expect(trace.reply).toEqual([]);
    // No verdict/summary line (ADR 0002).
    expect(trace.request.join('\n')).not.toMatch(/Outcome:/i);
  });

  it('a device id containing flood never flips the notice - only the flooded action does (#82)', () => {
    // Import preserves arbitrary device ids, so a delivered-to id like
    // 'flood-host' puts the WORD flood into a hop sentence without any
    // flood action. The notice selector must key on the leading action
    // token, not the substring anywhere in the line.
    let state = initialState;
    state = addPreset(state, 'host');
    state = addPreset(state, 'host');
    const [h1, other] = state.topology.devices.map((d) => d.id);
    state.topology.devices[1]!.id = 'flood-host';
    state = startLink(state, h1!);
    state = completeLink(state, other!);
    const trace = runTrace(state.topology, { from: h1!, kind: 'dhcp-discover' });
    expect(trace.request.some((line) => /^flooded\b/.test(line))).toBe(false);
    expect(trace.notices.join('\n')).toMatch(/broadcast delivery below/i);
    expect(trace.notices.join('\n')).not.toMatch(/flood below/i);
  });

  it('a direct-link DISCOVER renders without a flood hop and without the flood notice (#82)', () => {
    // No switch on the path: there is nothing to flood and no MAC table to
    // consult, so the flood-worded cold notice would be a lie here. The
    // DISCOVER itself is unchanged - no ARP, no OFFER, request only.
    let state = initialState;
    state = addPreset(state, 'host');
    state = addPreset(state, 'dhcp-server');
    const [h1, srv] = state.topology.devices.map((d) => d.id);
    state = startLink(state, h1!);
    state = completeLink(state, srv!);
    const trace = runTrace(state.topology, { from: h1!, kind: 'dhcp-discover' });
    expect(trace.request.some((line) => line.match(/flood/i))).toBe(false);
    expect(trace.request.some((line) => line.match(/arp/i))).toBe(false);
    expect(trace.request.some((line) => line.match(/offer/i))).toBe(false);
    expect(trace.reply).toEqual([]);
    expect(trace.notices.join('\n')).toMatch(/broadcast delivery below/i);
    expect(trace.notices.join('\n')).not.toMatch(/flood below/i);
    expect(trace.notices.join('\n')).not.toMatch(/arp exchange below/i);
  });

  it('two standalone dhcp-servers on one VLAN both OFFER a browser-originated DISCOVER (row 11 shape, #82)', () => {
    let state = initialState;
    state = addPreset(state, 'host');
    state = addPreset(state, 'switch');
    state = addPreset(state, 'dhcp-server');
    state = addPreset(state, 'dhcp-server');
    const [h1, sw, srv1, srv2] = state.topology.devices.map((d) => d.id);
    state = startLink(state, h1!);
    state = completeLink(state, sw!);
    state = startLink(state, sw!);
    state = completeLink(state, srv1!);
    state = startLink(state, sw!);
    state = completeLink(state, srv2!);
    // The switch preset's access ports sit on VLAN 1; the servers answer
    // on chassis.vlan 10, so move everyone onto the service VLAN.
    state = setPvid(state, sw!, '1', 10);
    state = setUntaggedVlans(state, sw!, '1', [10]);
    state = setPvid(state, sw!, '2', 10);
    state = setUntaggedVlans(state, sw!, '2', [10]);
    state = setPvid(state, sw!, '3', 10);
    state = setUntaggedVlans(state, sw!, '3', [10]);
    state = setPvid(state, sw!, '4', 10);
    state = setUntaggedVlans(state, sw!, '4', [10]);
    const trace = runTrace(state.topology, { from: h1!, kind: 'dhcp-discover' });
    // Row 11's hop truth before #63: both servers forward an answer back
    // (the OFFER), each as a dhcp-server hop naming the server chassis -
    // exactly two deliveries, one per server, never a duplicated single
    // delivery or an unrelated request-leg match.
    const serverLines = trace.request.filter((line) =>
      line.match(/dhcp-server/),
    );
    expect(serverLines.length).toBe(2);
    expect(
      trace.request.filter((line) => line.includes(srv1!)).length,
    ).toBe(1);
    expect(
      trace.request.filter((line) => line.includes(srv2!)).length,
    ).toBe(1);
    expect(
      trace.request.filter((line) => line.match(/delivered at host-1/)).length,
    ).toBe(2);
  });
});

describe('walk observations render in the trace panel (#63)', () => {
  function pvidMismatchState() {
    let state = initialState;
    state = addPreset(state, 'host');
    state = addPreset(state, 'switch');
    state = addPreset(state, 'switch');
    state = addPreset(state, 'host');
    const [h1, sw1, sw2, h2] = state.topology.devices.map((d) => d.id);
    state = startLink(state, h1!);
    state = completeLink(state, sw1!);
    state = startLink(state, sw1!);
    state = completeLink(state, sw2!);
    state = startLink(state, sw2!);
    state = completeLink(state, h2!);
    // Row 2: SW1 side in VLAN 10, SW2 side in VLAN 20. The sw1<->sw2
    // link occupies sw1 p2 and sw2 p1 (first-free port wiring above).
    state = setPvid(state, sw1!, '1', 10);
    state = setUntaggedVlans(state, sw1!, '1', [10]);
    state = setPvid(state, sw1!, '2', 10);
    state = setUntaggedVlans(state, sw1!, '2', [10]);
    state = setPvid(state, sw2!, '1', 20);
    state = setUntaggedVlans(state, sw2!, '1', [20]);
    state = setPvid(state, sw2!, '2', 20);
    state = setUntaggedVlans(state, sw2!, '2', [20]);
    const first = state.topology.devices[0]!;
    const last = state.topology.devices[3]!;
    return { state, h1: h1!, dstIp: last.ip! };
  }

  it('the row-2 vlan-leak sentence renders, labelled with its phase (#63)', () => {
    const { state, h1, dstIp } = pvidMismatchState();
    const trace = runTrace(state.topology, { from: h1, dstIp });
    const leak = trace.flowNotes.find((line) => /VLAN leak/.test(line));
    expect(leak).toBeDefined();
    expect(leak).toMatch(/^Request: /);
    expect(leak).toMatch(/entered VLAN 10 at/);
    expect(leak).toMatch(/arrived as VLAN 20 at/);
    // The reply walk mirrors the leak in the same panel.
    const replyLeak = trace.flowNotes.find(
      (line) => /^Reply: /.test(line) && /VLAN leak/.test(line),
    );
    expect(replyLeak).toBeDefined();
  });

  it('the row-6 loop observation renders on an unmanaged cycle (#63)', () => {
    let state = initialState;
    state = addPreset(state, 'unmanaged-switch');
    state = addPreset(state, 'unmanaged-switch');
    state = addPreset(state, 'host');
    state = addPreset(state, 'host');
    const [u1, u2, h1, h2] = state.topology.devices.map((d) => d.id);
    state = startLink(state, h1!);
    state = completeLink(state, u1!);
    state = startLink(state, u1!);
    state = completeLink(state, u2!);
    state = startLink(state, u2!);
    state = completeLink(state, u1!);
    state = startLink(state, h2!);
    state = completeLink(state, u2!);
    const trace = runTrace(state.topology, {
      from: h1!,
      dstIp: state.topology.devices[3]!.ip!,
    });
    const loop = trace.flowNotes.find((line) => /looped/i.test(line));
    expect(loop).toBeDefined();
    expect(loop).toMatch(/^Request: /);
    expect(loop).toMatch(/STP cannot break this loop/);
    // No verdict/summary line (ADR 0002).
    expect(trace.flowNotes.join('\n')).not.toMatch(/Outcome:/i);
  });
});

describe('Link.up failover and row 25 (#178)', () => {
  it('toggling a sole WAN link down hits catalogue row 25 and toggling back up restores round-trip', () => {
    let state = initialState;
    state = addPreset(state, 'router');
    state = addPreset(state, 'host');
    state = addPreset(state, 'host');
    const [rtr, h1, wanHost] = state.topology.devices.map((d) => d.id);
    state = setRouterIfaceVlan(state, rtr!, 'wan', undefined);
    state = startLink(state, h1!, '1');
    state = completeLink(state, rtr!, 'lan');
    state = startLink(state, rtr!, 'wan');
    state = completeLink(state, wanHost!, '1');
    state = setHostAddress(state, wanHost!, {
      ip: '203.0.113.1',
      prefix: 24,
      gateway: '203.0.113.2',
    });
    const wanLinkId = state.topology.links[1]!.id;

    // Up: round-trip succeeds
    const upTrace = runTrace(state.topology, { from: h1!, dstIp: '203.0.113.1' });
    expect(upTrace.outcome).toBe('round-trip');

    // Down: router drops at route-lookup with catalogue row 25 sentence
    const downState = setLinkUp(state, wanLinkId, false);
    const downTrace = runTrace(downState.topology, { from: h1!, dstIp: '1.1.1.1' });
    expect(downTrace.outcome).toBe('request-failed');
    const dropHop = downTrace.requestHops.find(
      (hop) => hop.device === rtr && hop.step === 'route-lookup' && hop.action === 'dropped',
    );
    expect(dropHop).toBeDefined();
    expect(downTrace.request.join('\n')).toContain(
      'Default via 203.0.113.1 skipped: its link is down — no usable route',
    );

    // Restored up: round-trip returns
    const restoredState = setLinkUp(downState, wanLinkId, true);
    const restoredTrace = runTrace(restoredState.topology, { from: h1!, dstIp: '203.0.113.1' });
    expect(restoredTrace.outcome).toBe('round-trip');
  });

  it('toggling WAN1 down on a 2-WAN router fails over traffic to WAN2', () => {
    let state = initialState;
    state = addPreset(state, 'router');
    state = addPreset(state, 'host');
    state = addPreset(state, 'host');
    state = addPreset(state, 'host');
    const [rtr, h1, wan1Host, wan2Host] = state.topology.devices.map((d) => d.id);
    state = setRouterIfaceVlan(state, rtr!, 'wan', undefined);
    state = setRouterPortCount(state, rtr!, 'wan', 2);
    state = startLink(state, h1!, '1');
    state = completeLink(state, rtr!, 'lan');
    state = startLink(state, rtr!, 'wan');
    state = completeLink(state, wan1Host!, '1');
    state = startLink(state, rtr!, 'wan2');
    state = completeLink(state, wan2Host!, '1');
    state = setHostAddress(state, wan1Host!, {
      ip: '203.0.113.1',
      prefix: 24,
      gateway: '203.0.113.2',
    });
    state = setHostAddress(state, wan2Host!, {
      ip: '198.51.100.1',
      prefix: 24,
      gateway: '198.51.100.2',
    });
    const wan1LinkId = state.topology.links[1]!.id;

    // Both up: external destination picks WAN1 (203.0.113.1)
    const bothUp = runTrace(state.topology, { from: h1!, dstIp: '1.1.1.1' });
    expect(
      bothUp.requestHops.some(
        (hop) => hop.device === rtr && hop.step === 'route-lookup' && hop.action === 'forwarded' && hop.outPort === 'wan',
      ),
    ).toBe(true);

    // WAN1 down: fails over to WAN2 (198.51.100.1)
    const wan1Down = setLinkUp(state, wan1LinkId, false);
    const failover = runTrace(wan1Down.topology, { from: h1!, dstIp: '1.1.1.1' });
    expect(
      failover.requestHops.some(
        (hop) => hop.device === rtr && hop.step === 'route-lookup' && hop.action === 'forwarded' && hop.outPort === 'wan2',
      ),
    ).toBe(true);
    expect(
      failover.requestHops.some(
        (hop) => hop.device === rtr && hop.outPort === 'wan',
      ),
    ).toBe(false);
  });
});

describe('STP toggle and catalogue row 16 (#181)', () => {
  it('unchecking STP on two redundantly linked managed switches triggers catalogue row 16 (mac-flap) and re-checking restores loop blocking (#181)', () => {
    let state = initialState;
    state = addPreset(state, 'host');
    state = addPreset(state, 'switch');
    state = addPreset(state, 'switch');
    state = addPreset(state, 'host');
    const [h1, sw1, sw2, h2] = state.topology.devices.map((d) => d.id);
    const h2Ip = state.topology.devices[3]!.ip!;

    // Two parallel links on VLAN 1 between sw1 and sw2 (ports 1 and 2)
    state = startLink(state, sw1!, '1');
    state = completeLink(state, sw2!, '1');
    state = startLink(state, sw1!, '2');
    state = completeLink(state, sw2!, '2');
    // Hosts on port 3 of each switch
    state = startLink(state, h1!, '1');
    state = completeLink(state, sw1!, '3');
    state = startLink(state, sw2!, '3');
    state = completeLink(state, h2!, '1');

    // STP off on both switches -> catalogue row 16 (mac-flap)
    const stpOff = setStpOn(setStpOn(state, sw1!, false), sw2!, false);
    const flapTrace = runTrace(stpOff.topology, { from: h1!, dstIp: h2Ip });
    expect(flapTrace.observationCodes).toContain('mac-flap');
    expect(flapTrace.flowNotes.join('\n')).toMatch(
      /seen on port .* and port .* within one step — MAC table is flapping/,
    );

    // STP back on -> loop blocked, round-trip succeeds cleanly
    const stpOn = setStpOn(setStpOn(stpOff, sw1!, true), sw2!, true);
    const cleanTrace = runTrace(stpOn.topology, { from: h1!, dstIp: h2Ip });
    expect(cleanTrace.observationCodes).not.toContain('mac-flap');
    expect(cleanTrace.outcome).toBe('round-trip');
  });
});

describe('mesh wireless SSID/VLAN and catalogue row 20 (#183)', () => {
  it('editing mesh-node SSID/VLAN to guest/30 via setWireless triggers catalogue row 20 (ssid-untagged) end-to-end from palette presets', () => {
    let state = initialState;
    state = addPreset(state, 'host');
    state = addPreset(state, 'mesh-node');
    state = addPreset(state, 'switch');
    state = addPreset(state, 'host');
    const [h1, mesh, sw, h2] = state.topology.devices.map((d) => d.id);
    const h2Ip = state.topology.devices[3]!.ip!;

    state = setPvid(state, sw!, '1', 10);
    state = setUntaggedVlans(state, sw!, '1', [10]);
    state = setPvid(state, sw!, '2', 10);
    state = setUntaggedVlans(state, sw!, '2', [10]);

    state = startLink(state, h1!, '1');
    state = completeLink(state, mesh!, 'wifi');
    state = startLink(state, mesh!, 'bh');
    state = completeLink(state, sw!, '1');
    state = startLink(state, sw!, '2');
    state = completeLink(state, h2!, '1');

    state = setWireless(state, mesh!, 'wlan', { ssid: 'guest', vlan: 30 });
    const trace = runTrace(state.topology, { from: h1!, dstIp: h2Ip });
    expect(trace.observationCodes).toContain('ssid-untagged');
    expect(trace.flowNotes.join('\n')).toContain(
      'Guest SSID maps to VLAN 30, but this node passes untagged only — clients landed in VLAN 10 with everything else',
    );
  });
});

describe('multi-SSID AP trunk end-to-end (#185, SPEC s3, s9)', () => {
  it('3-SSID AP drops VLAN 30 on uplink trunk until taggedVlans includes 30, then isolates VLAN 10 and VLAN 30', () => {
    let state = initialState;
    state = addPreset(state, 'access-point');
    state = addPreset(state, 'switch');
    state = addPreset(state, 'host'); // c10
    state = addPreset(state, 'host'); // c20
    state = addPreset(state, 'host'); // c30
    state = addPreset(state, 'host'); // h10
    state = addPreset(state, 'host'); // h30
    const [ap, sw, c10, c20, c30, h10, h30] = state.topology.devices.map((d) => d.id);
    const h10Ip = state.topology.devices[5]!.ip!;
    const h30Ip = state.topology.devices[6]!.ip!;

    // Add wlan2 (VLAN 20) and wlan3 (VLAN 30), rename to iot and guest
    state = addWirelessAp(state, ap!);
    state = addWirelessAp(state, ap!);
    state = setWireless(state, ap!, 'wlan2', { ssid: 'iot' });
    state = setWireless(state, ap!, 'wlan3', { ssid: 'guest' });

    // Configure switch: port 1 trunk [10, 20, 30], port 2 access VLAN 10, port 3 access VLAN 30
    state = setPortMode(state, sw!, '1', 'trunk');
    state = setTaggedVlans(state, sw!, '1', [10, 20, 30]);
    state = setPvid(state, sw!, '2', 10);
    state = setUntaggedVlans(state, sw!, '2', [10]);
    state = setPvid(state, sw!, '3', 30);
    state = setUntaggedVlans(state, sw!, '3', [30]);

    // Cable ap:up — sw:1, wireless clients to wifi/wifi2/wifi3, wired hosts to sw:2 and sw:3
    state = startLink(state, ap!, 'up');
    state = completeLink(state, sw!, '1');
    state = startLink(state, c10!, '1');
    state = completeLink(state, ap!, 'wifi');
    state = startLink(state, c20!, '1');
    state = completeLink(state, ap!, 'wifi2');
    state = startLink(state, c30!, '1');
    state = completeLink(state, ap!, 'wifi3');
    state = startLink(state, h10!, '1');
    state = completeLink(state, sw!, '2');
    state = startLink(state, h30!, '1');
    state = completeLink(state, sw!, '3');

    // 1. Before adding VLAN 30 to ap:up (taggedVlans still [10]):
    // c30 -> h30 fails on ap: the cold ARP broadcast classifies onto VLAN 30
    // and drops at destination-lookup because ap:up is not a member of VLAN 30
    // (never reaching sw).
    const beforeTrunk = runTrace(state.topology, { from: c30!, dstIp: h30Ip });
    expect(beforeTrunk.outcome).toBe('request-failed');
    expect(
      beforeTrunk.requestHops.some(
        (hop) =>
          hop.device === ap &&
          hop.step === 'ssid-vlan' &&
          hop.vlan === 30,
      ),
    ).toBe(true);
    expect(
      beforeTrunk.requestHops.some(
        (hop) =>
          hop.device === ap &&
          hop.step === 'destination-lookup' &&
          hop.action === 'dropped' &&
          hop.vlan === 30,
      ),
    ).toBe(true);
    expect(beforeTrunk.requestHops.some((hop) => hop.device === sw)).toBe(false);

    // 2. After adding VLANs [10, 20, 30] to ap:up trunk:
    state = setTaggedVlans(state, ap!, 'up', [10, 20, 30]);

    // c10 -> h10 succeeds (round-trip on VLAN 10)
    const v10Trace = runTrace(state.topology, { from: c10!, dstIp: h10Ip });
    expect(v10Trace.outcome).toBe('round-trip');
    expect(
      v10Trace.requestHops.some(
        (hop) => hop.device === ap && hop.step === 'ssid-vlan' && hop.vlan === 10,
      ),
    ).toBe(true);

    // c30 -> h30 succeeds (round-trip on VLAN 30)
    const v30Trace = runTrace(state.topology, { from: c30!, dstIp: h30Ip });
    expect(v30Trace.outcome).toBe('round-trip');
    expect(
      v30Trace.requestHops.some(
        (hop) => hop.device === ap && hop.step === 'ssid-vlan' && hop.vlan === 30,
      ),
    ).toBe(true);

    // c30 -> h10 fails (request-failed: VLAN 30 isolated from VLAN 10)
    const isolatedTrace = runTrace(state.topology, { from: c30!, dstIp: h10Ip });
    expect(isolatedTrace.outcome).toBe('request-failed');
  });
});
