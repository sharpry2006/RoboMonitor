/**
 * src/bambu-mqtt.mjs — 自实现最小 MQTT 3.1.1 编解码 + TLS 客户端（零依赖）。
 *
 * 纯函数（便于单测）：
 *   encodeRemainingLength / decodeRemainingLength
 *   encodeMqttConnect / encodeMqttSubscribe / encodeMqttPublish / encodeMqttPuback
 *   encodeMqttPubrec / encodeMqttPingreq / encodeMqttPingresp / encodeMqttDisconnect
 *   encodeMqttConnack / encodeMqttSuback（测试用最小服务端）
 *   decodeMqttPackets（支持分片累积：返回 {packets, rest}）
 *
 * 客户端：MqttClient — TLS 连接 ip:8883（rejectUnauthorized:false），用户名 bblp + access_code，
 * 订阅 device/<serial>/report；断线 10 秒起指数退避重连（上限 120 秒），30 秒定时 PING。
 * 任何错误只通过回调/日志暴露，绝不记录密码（access_code）。
 */
import tls from 'node:tls';
import { randomHex } from './util.mjs';

export const MQTT_PACKET_TYPES = Object.freeze({
  CONNECT: 1,
  CONNACK: 2,
  PUBLISH: 3,
  PUBACK: 4,
  PUBREC: 5,
  PUBREL: 6,
  PUBCOMP: 7,
  SUBSCRIBE: 8,
  SUBACK: 9,
  UNSUBSCRIBE: 10,
  UNSUBACK: 11,
  PINGREQ: 12,
  PINGRESP: 13,
  DISCONNECT: 14,
});

const PACKET_NAMES = Object.freeze({
  1: 'CONNECT',
  2: 'CONNACK',
  3: 'PUBLISH',
  4: 'PUBACK',
  5: 'PUBREC',
  6: 'PUBREL',
  7: 'PUBCOMP',
  8: 'SUBSCRIBE',
  9: 'SUBACK',
  10: 'UNSUBSCRIBE',
  11: 'UNSUBACK',
  12: 'PINGREQ',
  13: 'PINGRESP',
  14: 'DISCONNECT',
  15: 'AUTH',
});

export const MAX_REMAINING_LENGTH = 268435455;

// ---------------------------------------------------------------------------
// 基础编码
// ---------------------------------------------------------------------------

/** 变长编码剩余长度（1–4 字节）。 */
export function encodeRemainingLength(length) {
  let n = Number(length);
  if (!Number.isInteger(n) || n < 0 || n > MAX_REMAINING_LENGTH) {
    throw new Error(`MQTT 剩余长度非法：${length}`);
  }
  const bytes = [];
  do {
    let digit = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) digit |= 0x80;
    bytes.push(digit);
  } while (n > 0);
  return Buffer.from(bytes);
}

/**
 * 解码从 offset 开始的变长剩余长度。
 * @returns {{value:number|null, bytes:number, incomplete:boolean}}
 */
export function decodeRemainingLength(buffer, offset = 0) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  let multiplier = 1;
  let value = 0;
  for (let i = 0; i < 4; i += 1) {
    const index = offset + i;
    if (index >= buf.length) return { value: null, bytes: i, incomplete: true };
    const byte = buf[index];
    value += (byte & 0x7f) * multiplier;
    if ((byte & 0x80) === 0) return { value, bytes: i + 1, incomplete: false };
    multiplier *= 128;
  }
  throw new Error('MQTT 剩余长度超过 4 字节');
}

function encodeUint16(value) {
  const buf = Buffer.alloc(2);
  buf.writeUInt16BE(Number(value) & 0xffff, 0);
  return buf;
}

function encodeUtf8String(value) {
  const data = Buffer.from(String(value ?? ''), 'utf8');
  if (data.length > 65535) throw new Error('MQTT 字符串过长');
  return Buffer.concat([encodeUint16(data.length), data]);
}

function decodeUtf8String(buf, offset) {
  if (offset + 2 > buf.length) throw new Error('MQTT 字符串长度不完整');
  const len = buf.readUInt16BE(offset);
  const start = offset + 2;
  if (start + len > buf.length) throw new Error('MQTT 字符串内容不完整');
  return { value: buf.subarray(start, start + len).toString('utf8'), bytes: 2 + len };
}

function buildPacket(type, flags, body) {
  const first = ((type & 0x0f) << 4) | (flags & 0x0f);
  return Buffer.concat([Buffer.from([first]), encodeRemainingLength(body.length), body]);
}

// ---------------------------------------------------------------------------
// 控制报文编码
// ---------------------------------------------------------------------------

/** CONNECT（MQTT 3.1.1，cleanSession，可选用户名/密码）。 */
export function encodeMqttConnect({
  clientId = `rmmon-${randomHex(6)}`,
  username = '',
  password = '',
  keepAlive = 60,
  cleanSession = true,
  protocolName = 'MQTT',
  protocolLevel = 4,
} = {}) {
  const flags = (cleanSession ? 0x02 : 0) | (username ? 0x80 : 0) | (password ? 0x40 : 0);
  const variableHeader = Buffer.concat([
    encodeUtf8String(protocolName),
    Buffer.from([protocolLevel & 0xff, flags]),
    encodeUint16(keepAlive),
  ]);
  const parts = [variableHeader, encodeUtf8String(clientId)];
  if (username) parts.push(encodeUtf8String(username));
  if (password) parts.push(encodeUtf8String(password));
  return buildPacket(MQTT_PACKET_TYPES.CONNECT, 0, Buffer.concat(parts));
}

/** SUBSCRIBE（固定头 flags 必须为 0x02）。topics: string[] 或 {topic, qos}[]。 */
export function encodeMqttSubscribe({ packetId = 1, topics = [] } = {}) {
  const list = Array.isArray(topics) ? topics : [];
  const parts = [encodeUint16(packetId)];
  for (const item of list) {
    const topic = typeof item === 'string' ? item : item?.topic;
    const qos = typeof item === 'object' && item ? Number(item.qos) || 0 : 0;
    parts.push(encodeUtf8String(topic), Buffer.from([qos & 0x03]));
  }
  return buildPacket(MQTT_PACKET_TYPES.SUBSCRIBE, 0x02, Buffer.concat(parts));
}

/** PUBLISH（QoS 0/1；retain/dup 可选）。 */
export function encodeMqttPublish({
  topic = '',
  payload = '',
  qos = 0,
  retain = false,
  dup = false,
  packetId = 1,
} = {}) {
  const q = Number(qos) === 1 ? 1 : 0;
  const flags = (dup ? 0x08 : 0) | ((q & 0x03) << 1) | (retain ? 0x01 : 0);
  const payloadBuf = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload ?? ''), 'utf8');
  const parts = [encodeUtf8String(topic)];
  if (q > 0) parts.push(encodeUint16(packetId));
  parts.push(payloadBuf);
  return buildPacket(MQTT_PACKET_TYPES.PUBLISH, flags, Buffer.concat(parts));
}

export function encodeMqttPuback(packetId) {
  return buildPacket(MQTT_PACKET_TYPES.PUBACK, 0, encodeUint16(packetId));
}

export function encodeMqttPubrec(packetId) {
  return buildPacket(MQTT_PACKET_TYPES.PUBREC, 0, encodeUint16(packetId));
}

export function encodeMqttPingreq() {
  return Buffer.from([0xc0, 0x00]);
}

export function encodeMqttPingresp() {
  return Buffer.from([0xd0, 0x00]);
}

export function encodeMqttDisconnect() {
  return Buffer.from([0xe0, 0x00]);
}

/** CONNACK（测试/内置最小服务端使用）。 */
export function encodeMqttConnack({ sessionPresent = false, returnCode = 0 } = {}) {
  return buildPacket(MQTT_PACKET_TYPES.CONNACK, 0, Buffer.from([sessionPresent ? 0x01 : 0x00, returnCode & 0xff]));
}

/** SUBACK（测试/内置最小服务端使用）。 */
export function encodeMqttSuback({ packetId = 1, returnCodes = [0] } = {}) {
  const codes = Buffer.from((Array.isArray(returnCodes) ? returnCodes : [0]).map((c) => Number(c) & 0xff));
  return buildPacket(MQTT_PACKET_TYPES.SUBACK, 0, Buffer.concat([encodeUint16(packetId), codes]));
}

// ---------------------------------------------------------------------------
// 控制报文解码
// ---------------------------------------------------------------------------

function parsePacket(type, flags, body) {
  const name = PACKET_NAMES[type] || `UNKNOWN_${type}`;
  switch (type) {
    case MQTT_PACKET_TYPES.CONNACK: {
      if (body.length < 2) throw new Error('CONNACK 报文过短');
      return {
        type,
        name,
        flags,
        sessionPresent: (body[0] & 0x01) === 1,
        returnCode: body[1],
      };
    }
    case MQTT_PACKET_TYPES.PUBLISH: {
      const dup = (flags & 0x08) !== 0;
      const qos = (flags >> 1) & 0x03;
      const retain = (flags & 0x01) !== 0;
      const topicInfo = decodeUtf8String(body, 0);
      let offset = topicInfo.bytes;
      let packetId = null;
      if (qos > 0) {
        if (offset + 2 > body.length) throw new Error('PUBLISH 报文缺少 packetId');
        packetId = body.readUInt16BE(offset);
        offset += 2;
      }
      return {
        type,
        name,
        flags,
        dup,
        qos,
        retain,
        topic: topicInfo.value,
        packetId,
        payload: Buffer.from(body.subarray(offset)),
      };
    }
    case MQTT_PACKET_TYPES.PUBACK:
    case MQTT_PACKET_TYPES.PUBREC:
    case MQTT_PACKET_TYPES.PUBREL:
    case MQTT_PACKET_TYPES.PUBCOMP:
    case MQTT_PACKET_TYPES.UNSUBACK: {
      if (body.length < 2) throw new Error(`${name} 报文过短`);
      return { type, name, flags, packetId: body.readUInt16BE(0) };
    }
    case MQTT_PACKET_TYPES.SUBACK: {
      if (body.length < 2) throw new Error('SUBACK 报文过短');
      return {
        type,
        name,
        flags,
        packetId: body.readUInt16BE(0),
        returnCodes: Array.from(body.subarray(2)),
      };
    }
    case MQTT_PACKET_TYPES.PINGREQ:
    case MQTT_PACKET_TYPES.PINGRESP:
    case MQTT_PACKET_TYPES.DISCONNECT:
      return { type, name, flags };
    default:
      return { type, name, flags, payload: Buffer.from(body) };
  }
}

/**
 * 从字节流中解析尽可能多的完整 MQTT 报文；未收齐的尾部通过 rest 返回（分片累积）。
 * @returns {{packets:Array<object>, rest:Buffer}}
 */
export function decodeMqttPackets(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input || []);
  const packets = [];
  let offset = 0;
  while (offset < buf.length) {
    if (buf.length - offset < 2) break;
    const first = buf[offset];
    const type = first >> 4;
    const flags = first & 0x0f;
    const rl = decodeRemainingLength(buf, offset + 1);
    if (rl.incomplete) break;
    const headerLen = 1 + rl.bytes;
    const totalLen = headerLen + rl.value;
    if (buf.length - offset < totalLen) break;
    const body = buf.subarray(offset + headerLen, offset + totalLen);
    packets.push(parsePacket(type, flags, body));
    offset += totalLen;
  }
  return { packets, rest: Buffer.from(buf.subarray(offset)) };
}

// ---------------------------------------------------------------------------
// TLS 客户端
// ---------------------------------------------------------------------------

/**
 * 最小 MQTT 3.1.1 客户端：只负责连接、订阅、收消息、QoS1 PUBACK、PING 与退避重连。
 * 不暴露任何密码到日志或错误信息中。
 */
export class MqttClient {
  constructor({
    name = '',
    host,
    port = 8883,
    username = 'bblp',
    password = '',
    clientId = `rmmon-${randomHex(6)}`,
    keepAliveSec = 60,
    pingIntervalMs = 30000,
    connectTimeoutMs = 6000,
    reconnectBaseMs = 10000,
    reconnectMaxMs = 120000,
    tlsOptions = {},
    logger = null,
    onConnect = null,
    onMessage = null,
    onDisconnect = null,
    connectImpl = null,
  } = {}) {
    this.name = name || host || 'printer';
    this.host = host;
    this.port = port;
    this.username = username;
    this.password = password;
    this.clientId = clientId;
    this.keepAliveSec = keepAliveSec;
    this.pingIntervalMs = pingIntervalMs;
    this.connectTimeoutMs = connectTimeoutMs;
    this.reconnectBaseMs = reconnectBaseMs;
    this.reconnectMaxMs = reconnectMaxMs;
    this.tlsOptions = tlsOptions;
    this.logger = logger;
    this.onConnect = onConnect;
    this.onMessage = onMessage;
    this.onDisconnect = onDisconnect;
    this.connectImpl = connectImpl || ((options) => tls.connect(options));

    this._socket = null;
    this._buffer = Buffer.alloc(0);
    this._started = false;
    this._stopped = true;
    this._connected = false;
    this._handshakeSent = false;
    this._reconnectTimer = null;
    this._pingTimer = null;
    this._connectTimer = null;
    this._pingPending = false;
    this._backoffMs = reconnectBaseMs;
    this._attempts = 0;
    this._lastError = null;
    this._packetId = 0;
  }

  get connected() {
    return this._connected;
  }

  start() {
    if (this._started) return;
    this._started = true;
    this._stopped = false;
    this._backoffMs = this.reconnectBaseMs;
    this._attempts = 0;
    this._connect();
  }

  stop() {
    this._stopped = true;
    this._started = false;
    this._clearTimers();
    const socket = this._socket;
    this._socket = null;
    this._connected = false;
    this._handshakeSent = false;
    this._buffer = Buffer.alloc(0);
    if (socket) {
      try {
        if (typeof socket.write === 'function' && socket.writable !== false) socket.write(encodeMqttDisconnect());
      } catch {
        /* ignore */
      }
      try {
        socket.destroy();
      } catch {
        /* ignore */
      }
    }
  }

  _clearTimers() {
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    if (this._pingTimer) {
      clearInterval(this._pingTimer);
      this._pingTimer = null;
    }
    if (this._connectTimer) {
      clearTimeout(this._connectTimer);
      this._connectTimer = null;
    }
  }

  _connect() {
    if (this._stopped || this._socket) return;
    this._lastError = null;
    let socket;
    try {
      socket = this.connectImpl({
        host: this.host,
        port: this.port,
        rejectUnauthorized: false,
        ...this.tlsOptions,
      });
    } catch (err) {
      this._lastError = err?.code || err?.message || 'connect failed';
      this._logDisconnected(false);
      this._scheduleReconnect();
      return;
    }
    this._socket = socket;
    this._buffer = Buffer.alloc(0);
    this._connected = false;
    this._handshakeSent = false;
    this._pingPending = false;
    if (typeof socket.setNoDelay === 'function') {
      try {
        socket.setNoDelay(true);
      } catch {
        /* ignore */
      }
    }
    try {
      socket.setKeepAlive?.(true, 30000);
    } catch {
      /* ignore */
    }
    const readyEvent = socket.encrypted === true ? 'secureConnect' : 'connect';
    socket.on(readyEvent, () => this._onSocketReady(socket));
    socket.on('data', (chunk) => this._onData(socket, chunk));
    socket.on('error', (err) => {
      if (socket !== this._socket) return;
      this._lastError = err?.code || err?.message || 'socket error';
    });
    socket.on('close', () => this._onSocketClose(socket));
    this._connectTimer = setTimeout(() => {
      if (socket === this._socket && !this._connected) {
        this._lastError = this._lastError || 'connect timeout';
        try {
          socket.destroy();
        } catch {
          /* ignore */
        }
      }
    }, this.connectTimeoutMs);
    if (typeof this._connectTimer.unref === 'function') this._connectTimer.unref();
  }

  _onSocketReady(socket) {
    if (socket !== this._socket || this._handshakeSent || this._stopped) return;
    this._handshakeSent = true;
    try {
      socket.write(
        encodeMqttConnect({
          clientId: this.clientId,
          username: this.username,
          password: this.password,
          keepAlive: this.keepAliveSec,
          cleanSession: true,
        }),
      );
    } catch (err) {
      this._lastError = err?.message || 'write failed';
      try {
        socket.destroy();
      } catch {
        /* ignore */
      }
    }
  }

  _onData(socket, chunk) {
    if (socket !== this._socket) return;
    this._buffer = Buffer.concat([this._buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
    let decoded;
    try {
      decoded = decodeMqttPackets(this._buffer);
    } catch (err) {
      this._lastError = err?.message || 'decode error';
      try {
        socket.destroy();
      } catch {
        /* ignore */
      }
      return;
    }
    this._buffer = decoded.rest;
    for (const packet of decoded.packets) {
      if (socket !== this._socket || this._stopped) return;
      this._handlePacket(socket, packet);
    }
  }

  _handlePacket(socket, packet) {
    switch (packet.type) {
      case MQTT_PACKET_TYPES.CONNACK: {
        if (packet.returnCode === 0) {
          this._connected = true;
          this._backoffMs = this.reconnectBaseMs;
          this._attempts = 0;
          if (this._connectTimer) {
            clearTimeout(this._connectTimer);
            this._connectTimer = null;
          }
          this._startPingTimer(socket);
          try {
            this.onConnect?.({ name: this.name });
          } catch (err) {
            this.logger?.warn(`${this.name} MQTT onConnect 回调异常：${err?.message || err}`);
          }
        } else {
          this._lastError = `CONNACK 返回码 ${packet.returnCode}`;
          try {
            socket.destroy();
          } catch {
            /* ignore */
          }
        }
        break;
      }
      case MQTT_PACKET_TYPES.PUBLISH: {
        if (packet.qos === 1 && packet.packetId !== null && packet.packetId !== undefined) {
          try {
            socket.write(encodeMqttPuback(packet.packetId));
          } catch {
            /* ignore */
          }
        } else if (packet.qos === 2 && packet.packetId !== null && packet.packetId !== undefined) {
          try {
            socket.write(encodeMqttPubrec(packet.packetId));
          } catch {
            /* ignore */
          }
        }
        try {
          this.onMessage?.({ name: this.name, topic: packet.topic, payload: packet.payload });
        } catch (err) {
          this.logger?.warn(`${this.name} MQTT 消息处理异常：${err?.message || err}`);
        }
        break;
      }
      case MQTT_PACKET_TYPES.PINGRESP: {
        this._pingPending = false;
        break;
      }
      case MQTT_PACKET_TYPES.SUBACK:
      case MQTT_PACKET_TYPES.PUBACK:
      case MQTT_PACKET_TYPES.PUBREC:
      case MQTT_PACKET_TYPES.PUBREL:
      case MQTT_PACKET_TYPES.PUBCOMP:
      default:
        break;
    }
  }

  _startPingTimer(socket) {
    if (this._pingTimer) {
      clearInterval(this._pingTimer);
      this._pingTimer = null;
    }
    this._pingPending = false;
    this._pingTimer = setInterval(() => {
      if (this._stopped || socket !== this._socket) return;
      if (this._pingPending) {
        // 上一次 PING 未收到 PINGRESP，认为连接已失效，主动关闭触发重连。
        this._lastError = 'ping timeout';
        try {
          socket.destroy();
        } catch {
          /* ignore */
        }
        return;
      }
      this._pingPending = true;
      try {
        socket.write(encodeMqttPingreq());
      } catch {
        try {
          socket.destroy();
        } catch {
          /* ignore */
        }
      }
    }, this.pingIntervalMs);
    if (typeof this._pingTimer.unref === 'function') this._pingTimer.unref();
  }

  /** 发送 SUBSCRIBE；未连接返回 false。 */
  subscribe(topics) {
    if (!this._connected || !this._socket || this._stopped) return false;
    this._packetId = (this._packetId % 65535) + 1;
    try {
      this._socket.write(encodeMqttSubscribe({ packetId: this._packetId, topics }));
      return true;
    } catch (err) {
      this._lastError = err?.message || 'subscribe failed';
      return false;
    }
  }

  _onSocketClose(socket) {
    if (socket !== this._socket) return;
    const wasConnected = this._connected;
    const errorCode = this._lastError;
    this._socket = null;
    this._connected = false;
    this._handshakeSent = false;
    this._buffer = Buffer.alloc(0);
    if (this._connectTimer) {
      clearTimeout(this._connectTimer);
      this._connectTimer = null;
    }
    if (this._pingTimer) {
      clearInterval(this._pingTimer);
      this._pingTimer = null;
    }
    this._lastError = null;
    if (this._stopped) return;
    if (wasConnected) this.logger?.info(`${this.name} MQTT 已断开`);
    this._logDisconnected(wasConnected, errorCode);
    try {
      this.onDisconnect?.({ name: this.name, wasConnected, error: errorCode || null });
    } catch (err) {
      this.logger?.warn(`${this.name} MQTT onDisconnect 回调异常：${err?.message || err}`);
    }
    this._scheduleReconnect();
  }

  _logDisconnected(wasConnected, errorCode = this._lastError) {
    if (wasConnected) return;
    const reason = errorCode ? `（${String(errorCode).slice(0, 80)}）` : '';
    this.logger?.warn(`${this.name} MQTT 连接失败${reason}，稍后重试`);
  }

  _scheduleReconnect() {
    if (this._reconnectTimer || this._stopped) return;
    const delay = this._backoffMs;
    this._backoffMs = Math.min(this.reconnectMaxMs, this._backoffMs * 2);
    this._attempts += 1;
    this.logger?.info(`${this.name} MQTT 将在 ${Math.round(delay / 1000)} 秒后重连（第 ${this._attempts} 次）`);
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      this._connect();
    }, delay);
    if (typeof this._reconnectTimer.unref === 'function') this._reconnectTimer.unref();
  }
}
