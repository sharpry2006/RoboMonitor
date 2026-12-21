import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  MqttClient,
  decodeMqttPackets,
  decodeRemainingLength,
  encodeMqttConnack,
  encodeMqttConnect,
  encodeMqttDisconnect,
  encodeMqttPingreq,
  encodeMqttPingresp,
  encodeMqttPuback,
  encodeMqttPublish,
  encodeMqttSuback,
  encodeMqttSubscribe,
  encodeRemainingLength,
} from '../src/bambu-mqtt.mjs';
import { memoryLogger } from './helpers.mjs';

const TEST_PASSWORD = 'FAKE-ACCESS-CODE-FOR-TEST';

test('MQTT 剩余长度：变长编码/解码边界与不完整输入', () => {
  const cases = [
    [0, [0x00]],
    [1, [0x01]],
    [127, [0x7f]],
    [128, [0x80, 0x01]],
    [16383, [0xff, 0x7f]],
    [16384, [0x80, 0x80, 0x01]],
    [2097151, [0xff, 0xff, 0x7f]],
    [2097152, [0x80, 0x80, 0x80, 0x01]],
    [268435455, [0xff, 0xff, 0xff, 0x7f]],
  ];
  for (const [value, bytes] of cases) {
    const encoded = encodeRemainingLength(value);
    assert.deepEqual([...encoded], bytes, `encode ${value}`);
    const decoded = decodeRemainingLength(encoded, 0);
    assert.deepEqual(decoded, { value, bytes: bytes.length, incomplete: false });
  }
  // 偏移量
  const withPrefix = Buffer.concat([Buffer.from([0xaa, 0xbb]), encodeRemainingLength(300)]);
  assert.equal(decodeRemainingLength(withPrefix, 2).value, 300);
  // 不完整
  assert.deepEqual(decodeRemainingLength(Buffer.from([0x80]), 0), { value: null, bytes: 1, incomplete: true });
  assert.deepEqual(decodeRemainingLength(Buffer.from([0x80, 0x80]), 0), { value: null, bytes: 2, incomplete: true });
  assert.deepEqual(decodeRemainingLength(Buffer.alloc(0), 0), { value: null, bytes: 0, incomplete: true });
  // 超过 4 字节
  assert.throws(() => decodeRemainingLength(Buffer.from([0x80, 0x80, 0x80, 0x80, 0x01]), 0), /4 字节/);
  // 非法编码
  assert.throws(() => encodeRemainingLength(-1), /非法/);
  assert.throws(() => encodeRemainingLength(268435456), /非法/);
  assert.throws(() => encodeRemainingLength(1.5), /非法/);
});

test('CONNECT 编码：固定头、协议名、标志位、keepalive、clientId/用户名/密码', () => {
  const packet = encodeMqttConnect({ clientId: 'rmmon-abc123', username: 'bblp', password: TEST_PASSWORD, keepAlive: 60, cleanSession: true });
  assert.equal(packet[0], 0x10);
  const rl = decodeRemainingLength(packet, 1);
  assert.equal(rl.incomplete, false);
  const body = packet.subarray(1 + rl.bytes, 1 + rl.bytes + rl.value);
  assert.equal(body.length, rl.value);
  // 协议名 "MQTT"
  assert.equal(body.readUInt16BE(0), 4);
  assert.equal(body.subarray(2, 6).toString('utf8'), 'MQTT');
  assert.equal(body[6], 4); // protocol level
  assert.equal(body[7], 0xc2); // cleanSession | username | password
  assert.equal(body.readUInt16BE(8), 60); // keepalive
  let offset = 10;
  const readStr = () => {
    const len = body.readUInt16BE(offset);
    const str = body.subarray(offset + 2, offset + 2 + len).toString('utf8');
    offset += 2 + len;
    return str;
  };
  assert.equal(readStr(), 'rmmon-abc123');
  assert.equal(readStr(), 'bblp');
  assert.equal(readStr(), TEST_PASSWORD);
  assert.equal(offset, body.length);

  // 无用户名/密码：flags 仅 cleanSession
  const anon = encodeMqttConnect({ clientId: 'c', keepAlive: 30, cleanSession: false });
  const anonRl = decodeRemainingLength(anon, 1);
  const anonBody = anon.subarray(1 + anonRl.bytes);
  assert.equal(anonBody[7], 0x00);
  assert.equal(anonBody.readUInt16BE(8), 30);

  // 解码器可识别 CONNECT 固定头
  const { packets, rest } = decodeMqttPackets(packet);
  assert.equal(rest.length, 0);
  assert.equal(packets[0].type, 1);
  assert.equal(packets[0].name, 'CONNECT');
});

test('SUBSCRIBE / PUBLISH / PUBACK / PING / DISCONNECT 编码与解码', () => {
  // SUBSCRIBE
  const sub = encodeMqttSubscribe({ packetId: 7, topics: [{ topic: 'device/00M09A123456789/report', qos: 0 }] });
  assert.equal(sub[0], 0x82);
  const subRl = decodeRemainingLength(sub, 1);
  const subBody = sub.subarray(1 + subRl.bytes);
  assert.equal(subBody.readUInt16BE(0), 7);
  const topicLen = subBody.readUInt16BE(2);
  assert.equal(subBody.subarray(4, 4 + topicLen).toString('utf8'), 'device/00M09A123456789/report');
  assert.equal(subBody[4 + topicLen], 0);
  assert.equal(subBody.length, 4 + topicLen + 1);

  // PUBLISH QoS0
  const payload = JSON.stringify({ print: { gcode_state: 'RUNNING', mc_percent: 42, subtask_name: '测试任务-中文' } });
  const pub0 = encodeMqttPublish({ topic: 'device/00M/report', payload });
  assert.equal(pub0[0], 0x30);
  let decoded = decodeMqttPackets(pub0);
  assert.equal(decoded.rest.length, 0);
  assert.equal(decoded.packets.length, 1);
  let pub = decoded.packets[0];
  assert.equal(pub.type, 3);
  assert.equal(pub.name, 'PUBLISH');
  assert.equal(pub.topic, 'device/00M/report');
  assert.equal(pub.qos, 0);
  assert.equal(pub.retain, false);
  assert.equal(pub.dup, false);
  assert.equal(pub.packetId, null);
  assert.equal(pub.payload.toString('utf8'), payload);

  // PUBLISH QoS1 + retain + dup
  const pub1 = encodeMqttPublish({ topic: 'a/b', payload: 'hello', qos: 1, packetId: 99, retain: true, dup: true });
  assert.equal(pub1[0], 0x3b); // dup(8) | qos1(2) | retain(1)
  decoded = decodeMqttPackets(pub1);
  pub = decoded.packets[0];
  assert.equal(pub.dup, true);
  assert.equal(pub.qos, 1);
  assert.equal(pub.retain, true);
  assert.equal(pub.packetId, 99);
  assert.equal(pub.payload.toString('utf8'), 'hello');

  // QoS1 二进制 payload
  const bin = Buffer.from([0, 1, 2, 255, 254]);
  const pubBin = encodeMqttPublish({ topic: 'bin', payload: bin, qos: 1, packetId: 1 });
  assert.deepEqual(decodeMqttPackets(pubBin).packets[0].payload, bin);

  // PUBACK
  const puback = encodeMqttPuback(99);
  assert.deepEqual([...puback], [0x40, 0x02, 0x00, 0x63]);
  assert.equal(decodeMqttPackets(puback).packets[0].packetId, 99);

  // PINGREQ / PINGRESP / DISCONNECT
  assert.deepEqual([...encodeMqttPingreq()], [0xc0, 0x00]);
  assert.deepEqual([...encodeMqttPingresp()], [0xd0, 0x00]);
  assert.deepEqual([...encodeMqttDisconnect()], [0xe0, 0x00]);
  assert.equal(decodeMqttPackets(Buffer.concat([encodeMqttPingresp(), encodeMqttDisconnect()])).packets.map((p) => p.name).join(','), 'PINGRESP,DISCONNECT');

  // CONNACK / SUBACK（服务端报文）
  const connack = encodeMqttConnack({ sessionPresent: true, returnCode: 0 });
  assert.deepEqual([...connack], [0x20, 0x02, 0x01, 0x00]);
  const ca = decodeMqttPackets(connack).packets[0];
  assert.equal(ca.sessionPresent, true);
  assert.equal(ca.returnCode, 0);
  assert.equal(decodeMqttPackets(encodeMqttConnack({ returnCode: 5 })).packets[0].returnCode, 5);
  const suback = encodeMqttSuback({ packetId: 7, returnCodes: [0, 1] });
  const sa = decodeMqttPackets(suback).packets[0];
  assert.equal(sa.name, 'SUBACK');
  assert.equal(sa.packetId, 7);
  assert.deepEqual(sa.returnCodes, [0, 1]);
});

test('decodeMqttPackets：多报文拼接、任意分片累积与尾部残余', () => {
  const pkt1 = encodeMqttConnack({ returnCode: 0 });
  const pkt2 = encodeMqttPublish({
    topic: 'device/00M09A123456789/report',
    payload: JSON.stringify({ print: { gcode_state: 'RUNNING', mc_percent: 42, subtask_name: '长任务'.repeat(20) } }),
  });
  const pkt3 = encodeMqttPingresp();
  const stream = Buffer.concat([pkt1, pkt2, pkt3]);

  // 一次全部收到
  let decoded = decodeMqttPackets(stream);
  assert.equal(decoded.rest.length, 0);
  assert.deepEqual(decoded.packets.map((p) => p.name), ['CONNACK', 'PUBLISH', 'PINGRESP']);
  const fullPayload = decoded.packets[1].payload.toString('utf8');

  // 逐字节分片：模拟 TCP 拆包
  let buffer = Buffer.alloc(0);
  const collected = [];
  for (let i = 0; i < stream.length; i += 1) {
    buffer = Buffer.concat([buffer, stream.subarray(i, i + 1)]);
    const out = decodeMqttPackets(buffer);
    collected.push(...out.packets);
    buffer = out.rest;
  }
  assert.equal(buffer.length, 0);
  assert.deepEqual(collected.map((p) => p.name), ['CONNACK', 'PUBLISH', 'PINGRESP']);
  assert.equal(collected[1].payload.toString('utf8'), fullPayload);

  // 随机分片长度（确定性模式）
  const sizes = [1, 2, 3, 5, 8, 13, 21, 34, 55, 89];
  buffer = Buffer.alloc(0);
  const collected2 = [];
  let pos = 0;
  let si = 0;
  while (pos < stream.length) {
    const size = sizes[si % sizes.length];
    si += 1;
    buffer = Buffer.concat([buffer, stream.subarray(pos, pos + size)]);
    pos += size;
    const out = decodeMqttPackets(buffer);
    collected2.push(...out.packets);
    buffer = out.rest;
  }
  const tail = decodeMqttPackets(buffer);
  collected2.push(...tail.packets);
  assert.deepEqual(collected2.map((p) => p.name), ['CONNACK', 'PUBLISH', 'PINGRESP']);
  assert.equal(tail.rest.length, 0);

  // 尾部不完整 PUBLISH 留在 rest
  const partial = Buffer.concat([pkt3, pkt2.subarray(0, 5)]);
  decoded = decodeMqttPackets(partial);
  assert.deepEqual(decoded.packets.map((p) => p.name), ['PINGRESP']);
  assert.equal(decoded.rest.length, 5);
  // 头部仅 1 字节
  decoded = decodeMqttPackets(Buffer.from([0x30]));
  assert.equal(decoded.packets.length, 0);
  assert.equal(decoded.rest.length, 1);
});

class FakeSocket extends EventEmitter {
  constructor() {
    super();
    this.encrypted = false;
    this.writes = [];
    this.writable = true;
    this.destroyed = false;
  }
  setNoDelay() {}
  setKeepAlive() {}
  write(buf) {
    this.writes.push(Buffer.from(buf));
    return true;
  }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit('close');
  }
}

function readFirstConnect(socket) {
  const pkt = socket.writes[0];
  assert.equal(pkt[0], 0x10, '第一条写入应为 CONNECT');
  return pkt;
}

test('MqttClient：CONNECT → CONNACK → SUBSCRIBE → PUBLISH(QoS1) → PUBACK → PING → stop', async () => {
  const sockets = [];
  const logger = memoryLogger();
  const events = [];
  const client = new MqttClient({
    name: 'X1C-一号机',
    host: '192.0.2.10',
    port: 8883,
    username: 'bblp',
    password: TEST_PASSWORD,
    clientId: 'rmmon-test',
    pingIntervalMs: 25,
    reconnectBaseMs: 10000,
    logger,
    connectImpl: (opts) => {
      assert.equal(opts.host, '192.0.2.10');
      assert.equal(opts.port, 8883);
      assert.equal(opts.rejectUnauthorized, false);
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    onConnect: () => events.push('connect'),
    onMessage: (msg) => events.push({ type: 'message', topic: msg.topic, payload: msg.payload.toString('utf8') }),
    onDisconnect: (info) => events.push({ type: 'disconnect', info }),
  });
  client.start();
  assert.equal(sockets.length, 1);
  const socket = sockets[0];
  socket.emit('connect');
  const connectPacket = readFirstConnect(socket);
  const rl = decodeRemainingLength(connectPacket, 1);
  const body = connectPacket.subarray(1 + rl.bytes);
  assert.equal(body.subarray(2, 6).toString('utf8'), 'MQTT');
  // 密码只出现在 CONNECT 报文中，不出现在日志里
  assert.ok(connectPacket.includes(Buffer.from(TEST_PASSWORD)));

  // CONNACK 成功
  socket.emit('data', encodeMqttConnack({ returnCode: 0 }));
  assert.equal(client.connected, true);
  assert.deepEqual(events, ['connect']);

  // 订阅
  assert.equal(client.subscribe([{ topic: 'device/00M09A123456789/report', qos: 0 }]), true);
  const subPacket = socket.writes[1];
  assert.equal(subPacket[0], 0x82);
  assert.ok(subPacket.includes(Buffer.from('device/00M09A123456789/report')));

  // PUBLISH QoS1 → onMessage + 自动 PUBACK
  const payload = JSON.stringify({ print: { gcode_state: 'RUNNING', mc_percent: 42 } });
  socket.emit('data', encodeMqttPublish({ topic: 'device/00M09A123456789/report', payload, qos: 1, packetId: 42 }));
  assert.equal(events.length, 2);
  assert.equal(events[1].type, 'message');
  assert.equal(events[1].topic, 'device/00M09A123456789/report');
  assert.equal(events[1].payload, payload);
  const ack = socket.writes[socket.writes.length - 1];
  assert.equal(ack[0], 0x40);
  assert.equal(ack.readUInt16BE(2), 42);

  // 分片收到一条 PUBLISH
  const pubFrag = encodeMqttPublish({ topic: 'device/00M09A123456789/report', payload: payload, qos: 1, packetId: 43 });
  socket.emit('data', pubFrag.subarray(0, 10));
  assert.equal(events.length, 2, '不完整报文不应触发回调');
  socket.emit('data', pubFrag.subarray(10));
  assert.equal(events.length, 3);
  assert.equal(events[2].payload, payload);

  // 定时 PING（30s 默认；测试用 25ms）
  await new Promise((r) => setTimeout(r, 45));
  const pingPackets = socket.writes.filter((w) => w[0] === 0xc0 && w[1] === 0x00);
  assert.ok(pingPackets.length >= 1, '应发送 PINGREQ');
  socket.emit('data', encodeMqttPingresp());
  await new Promise((r) => setTimeout(r, 10));

  // 日志不含密码
  assert.equal(logger.lines.join('\n').includes(TEST_PASSWORD), false);

  // stop：发送 DISCONNECT、销毁 socket、清理定时器、不触发 onDisconnect
  const eventsBeforeStop = events.length;
  client.stop();
  assert.equal(socket.destroyed, true);
  assert.equal(socket.writes.some((w) => w[0] === 0xe0), true);
  assert.equal(client._pingTimer, null);
  assert.equal(client._reconnectTimer, null);
  assert.equal(client._connectTimer, null);
  assert.equal(events.length, eventsBeforeStop, '主动 stop 不应触发 onDisconnect');
  assert.equal(client.connected, false);
});

test('MqttClient：断线触发 onDisconnect、指数退避 10s 起（上限 120s）与重连', async () => {
  const sockets = [];
  const events = [];
  const logger = memoryLogger();
  const client = new MqttClient({
    name: 'X1C-二号机',
    host: '192.0.2.11',
    password: TEST_PASSWORD,
    clientId: 'rmmon-test2',
    reconnectBaseMs: 20,
    reconnectMaxMs: 60,
    pingIntervalMs: 60000,
    logger,
    connectImpl: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    onConnect: () => events.push('connect'),
    onDisconnect: (info) => events.push({ type: 'disconnect', wasConnected: info.wasConnected }),
  });
  // 默认退避参数为 10s 起、120s 上限
  const defaultClient = new MqttClient({ host: '192.0.2.99' });
  assert.equal(defaultClient.reconnectBaseMs, 10000);
  assert.equal(defaultClient.reconnectMaxMs, 120000);
  assert.equal(defaultClient.pingIntervalMs, 30000);
  assert.equal(defaultClient.keepAliveSec, 60);

  client.start();
  const s1 = sockets[0];
  s1.emit('connect');
  s1.emit('data', encodeMqttConnack({ returnCode: 0 }));
  assert.equal(client.connected, true);
  assert.equal(client._backoffMs, 20, '连接成功后重置退避');

  // 连接中断线
  s1.emit('error', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }));
  s1.emit('close');
  assert.equal(client.connected, false);
  assert.equal(events.filter((e) => e.type === 'disconnect').length, 1);
  assert.equal(events.at(-1).wasConnected, true);
  assert.equal(client._backoffMs, 40, '首次断线后退避翻倍 20→40');
  assert.ok(logger.lines.some((l) => l.includes('X1C-二号机 MQTT 已断开')));
  assert.equal(logger.lines.join('\n').includes(TEST_PASSWORD), false);

  // 等待第一次重连（20ms）
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(sockets.length, 2, '应按退避时间重连');
  // 第二次连接失败（CONNACK 非 0）→ 销毁 → 退避 60（上限）
  const s2 = sockets[1];
  s2.emit('connect');
  s2.emit('data', encodeMqttConnack({ returnCode: 5 }));
  assert.equal(s2.destroyed, true);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(client._backoffMs, 60);
  // 等待重连（40ms）→ 第三次连接
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(sockets.length, 3);
  // 第三次连接成功，退避重置
  sockets[2].emit('connect');
  sockets[2].emit('data', encodeMqttConnack({ returnCode: 0 }));
  assert.equal(client.connected, true);
  assert.equal(client._backoffMs, 20);
  assert.equal(events.filter((e) => e === 'connect').length, 2);

  client.stop();
  assert.equal(client._reconnectTimer, null);
  // s1 由测试模拟对端关闭；s2（CONNACK 拒绝）与当前 s3 由客户端销毁
  assert.equal(sockets[1].destroyed, true);
  assert.equal(sockets[2].destroyed, true);
});

test('MqttClient：同步连接错误只记录错误码，不崩溃、不泄露密码；stop 取消重连', async () => {
  const logger = memoryLogger();
  let attempts = 0;
  const client = new MqttClient({
    name: 'P1S zqc',
    host: '192.0.2.12',
    password: TEST_PASSWORD,
    reconnectBaseMs: 25,
    reconnectMaxMs: 100,
    logger,
    connectImpl: () => {
      attempts += 1;
      throw Object.assign(new Error(`connect ECONNREFUSED 192.0.2.12:8883 password=${TEST_PASSWORD}`), { code: 'ECONNREFUSED' });
    },
  });
  client.start();
  assert.equal(attempts, 1);
  assert.ok(logger.lines.some((l) => l.includes('[WARN]') && l.includes('P1S zqc')));
  assert.equal(logger.lines.join('\n').includes(TEST_PASSWORD), false, '日志绝不能包含 access_code');
  const timer = client._reconnectTimer;
  assert.ok(timer, '应安排重连');
  client.stop();
  assert.equal(client._reconnectTimer, null);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(attempts, 1, 'stop 后不应继续重连');
});
