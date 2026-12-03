import { afterEach, describe, expect, it } from 'vitest';
import { AndroidLanBridge } from '../../main/services/AndroidLanBridge';
import { isSmsNotification } from '../otp';

describe('AndroidLanBridge', () => {
  let bridge: AndroidLanBridge | null = null;

  afterEach(async () => {
    if (bridge) {
      await bridge.stop();
      bridge = null;
    }
  });

  async function startBridge(): Promise<{ bridge: AndroidLanBridge; baseUrl: string }> {
    const instance = new AndroidLanBridge({ port: 0, host: '127.0.0.1' });
    bridge = instance;
    const status = await instance.start();
    expect(status.running).toBe(true);
    expect(status.port).toBeGreaterThan(0);
    expect(status.pairingCode).toMatch(/^\d{6}$/);
    return { bridge: instance, baseUrl: `http://127.0.0.1:${status.port}` };
  }

  it('serves self-contained Chinese Web Companion HTML at GET /', async () => {
    const { baseUrl } = await startBridge();
    const res = await fetch(`${baseUrl}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    const html = await res.text();
    expect(html).toContain('PhoneBridge 局域网伴侣');
    expect(html).toContain('/api/pair');
    expect(html).toContain('/api/event');
    expect(html).not.toMatch(/https?:\/\/(cdn|unpkg|jsdelivr|googleapis)/i);
  });

  it('rejects wrong pairing code with 401 and malformed JSON with 400', async () => {
    const { baseUrl } = await startBridge();

    const badCodeRes = await fetch(`${baseUrl}/api/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingCode: '000000', deviceName: 'Pixel 9' })
    });
    expect(badCodeRes.status).toBe(401);

    const badJsonRes = await fetch(`${baseUrl}/api/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not-valid-json'
    });
    expect(badJsonRes.status).toBe(400);
  });

  it('pairs with valid code, enforces bearer auth, and emits battery/notification/sms/call events', async () => {
    const { bridge: instance, baseUrl } = await startBridge();

    expect(instance.queueCommand({ type: 'hangup_call', payload: {} })).toBe(false);

    const unauthEvent = await fetch(`${baseUrl}/api/event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'battery', batteryLevel: 80 })
    });
    expect(unauthEvent.status).toBe(401);

    const unauthCmds = await fetch(`${baseUrl}/api/commands`);
    expect(unauthCmds.status).toBe(401);

    const pairedEvents: unknown[] = [];
    instance.on('device_paired', (ev) => pairedEvents.push(ev));

    const code = instance.regeneratePairingCode();
    expect(code).toMatch(/^\d{6}$/);

    const pairRes = await fetch(`${baseUrl}/api/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingCode: code, deviceName: 'Xiaomi 15', batteryLevel: 92 })
    });
    expect(pairRes.status).toBe(200);
    const pairData = (await pairRes.json()) as { ok: boolean; deviceId: string; token: string };
    expect(pairData.ok).toBe(true);
    expect(pairData.deviceId).toMatch(/^android-lan\|[a-f0-9]+$/);
    expect(pairData.token).toMatch(/^[a-f0-9]{64}$/);
    expect(pairedEvents).toHaveLength(1);

    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${pairData.token}`
    };

    const batteryEvents: Array<{ deviceId: string; batteryLevel: number }> = [];
    instance.on('battery_update', (ev) => batteryEvents.push(ev));
    const batRes = await fetch(`${baseUrl}/api/event`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ kind: 'battery', batteryLevel: 145 })
    });
    expect(batRes.status).toBe(200);
    expect(batteryEvents).toEqual([{ deviceId: pairData.deviceId, batteryLevel: 100 }]);

    const notifications: Array<Record<string, unknown>> = [];
    instance.on('notification_added', (ev) => notifications.push(ev));

    const notifRes = await fetch(`${baseUrl}/api/event`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        kind: 'notification',
        appId: 'com.tencent.mm',
        appName: '微信',
        category: 'social',
        title: '张三',
        message: '晚上一起吃饭吗'
      })
    });
    expect(notifRes.status).toBe(200);

    const smsRes = await fetch(`${baseUrl}/api/event`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        kind: 'sms',
        title: '10086',
        message: '您的验证码是 654321，5分钟内有效。'
      })
    });
    expect(smsRes.status).toBe(200);

    expect(notifications).toHaveLength(2);
    expect(Number(notifications[0].uid)).toBeGreaterThan(700_000_000);
    expect(Number(notifications[1].uid)).toBeGreaterThan(Number(notifications[0].uid));
    expect(notifications[1].appId).toBe('com.android.mms');
    expect(notifications[1].appName).toBe('信息');
    expect(notifications[1].category).toBe('social');
    expect(
      isSmsNotification(String(notifications[1].appId), String(notifications[1].appName))
    ).toBe(true);

    const incomingCalls: Array<Record<string, unknown>> = [];
    const endedCalls: Array<Record<string, unknown>> = [];
    instance.on('incoming_call', (ev) => incomingCalls.push(ev));
    instance.on('call_ended', (ev) => endedCalls.push(ev));

    const callInRes = await fetch(`${baseUrl}/api/event`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ kind: 'incoming_call', caller: '13800138000' })
    });
    expect(callInRes.status).toBe(200);
    expect(incomingCalls).toHaveLength(1);
    expect(incomingCalls[0].caller).toBe('13800138000');

    const callEndRes = await fetch(`${baseUrl}/api/event`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ kind: 'call_ended' })
    });
    expect(callEndRes.status).toBe(200);
    expect(endedCalls).toHaveLength(1);
  });

  it('queues and drains commands via GET /api/commands and handles disconnect', async () => {
    const { bridge: instance, baseUrl } = await startBridge();
    const { pairingCode } = instance.getStatus();

    const pairRes = await fetch(`${baseUrl}/api/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingCode, deviceName: 'OnePlus' })
    });
    const { token, deviceId } = (await pairRes.json()) as { token: string; deviceId: string };

    expect(
      instance.queueCommand({ type: 'send_sms', payload: { to: '10086', body: 'CXLL' } })
    ).toBe(true);

    const cmdRes = await fetch(`${baseUrl}/api/commands`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    expect(cmdRes.status).toBe(200);
    const cmdData = (await cmdRes.json()) as {
      ok: boolean;
      commands: Array<{ type: string; payload: Record<string, unknown> }>;
    };
    expect(cmdData.ok).toBe(true);
    expect(cmdData.commands).toHaveLength(1);
    expect(cmdData.commands[0].type).toBe('send_sms');
    expect(cmdData.commands[0].payload).toEqual({ to: '10086', body: 'CXLL' });

    const secondDrain = await fetch(`${baseUrl}/api/commands`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    const secondData = (await secondDrain.json()) as { commands: unknown[] };
    expect(secondData.commands).toHaveLength(0);

    const disconnected: Array<{ id: string }> = [];
    instance.on('device_disconnected', (ev) => disconnected.push(ev));

    const disRes = await fetch(`${baseUrl}/api/disconnect`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    });
    expect(disRes.status).toBe(200);
    expect(disconnected).toEqual([{ id: deviceId }]);

    const afterDis = await fetch(`${baseUrl}/api/event`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ kind: 'heartbeat' })
    });
    expect(afterDis.status).toBe(401);
  });

  it('rejects request bodies larger than 64 KB with 413 Payload Too Large', async () => {
    const { baseUrl } = await startBridge();
    const oversized = 'a'.repeat(70 * 1024);

    const res = await fetch(`${baseUrl}/api/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingCode: '123456', deviceName: oversized })
    });
    expect(res.status).toBe(413);
  });

  it('rotates pairingCode after successful pairing and throttles 5+ failed attempts with 429', async () => {
    const { bridge: instance, baseUrl } = await startBridge();
    const firstCode = instance.getStatus().pairingCode;

    const okPair = await fetch(`${baseUrl}/api/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingCode: firstCode, deviceName: 'Pixel 9' })
    });
    expect(okPair.status).toBe(200);

    const rotatedCode = instance.getStatus().pairingCode;
    expect(rotatedCode).toMatch(/^\d{6}$/);
    expect(rotatedCode).not.toBe(firstCode);

    const wrongCode = rotatedCode === '000000' ? '111111' : '000000';
    for (let i = 0; i < 4; i++) {
      const failRes = await fetch(`${baseUrl}/api/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairingCode: wrongCode })
      });
      expect(failRes.status).toBe(401);
    }

    const fifthFail = await fetch(`${baseUrl}/api/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingCode: wrongCode })
    });
    expect(fifthFail.status).toBe(429);
    expect(instance.getStatus().pairingCode).not.toBe(rotatedCode);

    const sixthAttempt = await fetch(`${baseUrl}/api/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingCode: instance.getStatus().pairingCode })
    });
    expect(sixthAttempt.status).toBe(429);
  });

  it('stops cleanly and resets running status', async () => {
    const { bridge: instance } = await startBridge();
    await instance.stop();
    const status = instance.getStatus();
    expect(status.running).toBe(false);
    expect(status.urls).toEqual([]);
    expect(status.connectedDevice).toBeNull();
  });
});
