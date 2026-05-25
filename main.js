const QR_CONFIGS = {
  1: { size: 21, total: 26, data: 16, ec: 10, blocks: [16], align: [] },
  2: { size: 25, total: 44, data: 28, ec: 16, blocks: [28], align: [6, 18] },
  3: { size: 29, total: 70, data: 44, ec: 26, blocks: [44], align: [6, 22] },
  4: { size: 33, total: 100, data: 64, ec: 18, blocks: [32, 32], align: [6, 26] },
};

function gfTables() {
  const exp = new Array(512);
  const log = new Array(256);
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    exp[i] = x;
    log[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) exp[i] = exp[i - 255];
  return { exp, log };
}

const GF = gfTables();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF.exp[GF.log[a] + GF.log[b]];
}

function rsGenerator(degree) {
  let result = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = [1, GF.exp[i]];
    const product = new Array(result.length + 1).fill(0);
    for (let j = 0; j < result.length; j += 1) {
      product[j] ^= result[j];
      product[j + 1] ^= gfMul(result[j], next[1]);
    }
    result = product;
  }
  return result;
}

function rsRemainder(data, degree) {
  const divisor = rsGenerator(degree);
  const result = new Array(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ result.shift();
    result.push(0);
    for (let i = 0; i < degree; i += 1) {
      result[i] ^= gfMul(divisor[i + 1], factor);
    }
  }
  return result;
}

class BitBuffer {
  constructor() {
    this.bits = [];
  }

  append(value, length) {
    for (let i = length - 1; i >= 0; i -= 1) {
      this.bits.push((value >>> i) & 1);
    }
  }

  toCodewords(capacity) {
    const maxBits = capacity * 8;
    this.append(0, Math.min(4, maxBits - this.bits.length));
    while (this.bits.length % 8 !== 0) this.bits.push(0);
    const words = [];
    for (let i = 0; i < this.bits.length; i += 8) {
      words.push(Number.parseInt(this.bits.slice(i, i + 8).join(""), 2));
    }
    for (let pad = 0; words.length < capacity; pad += 1) {
      words.push(pad % 2 === 0 ? 0xec : 0x11);
    }
    return words;
  }
}

function chooseVersion(bytes) {
  for (const version of [1, 2, 3, 4]) {
    const capacity = QR_CONFIGS[version].data * 8;
    const required = 4 + 8 + bytes.length * 8;
    if (required <= capacity) return version;
  }
  throw new Error("QR URL is too long for the built-in generator.");
}

function encodeData(text, config) {
  const bytes = [...new TextEncoder().encode(text)];
  const bits = new BitBuffer();
  bits.append(0b0100, 4);
  bits.append(bytes.length, 8);
  for (const byte of bytes) bits.append(byte, 8);
  const data = bits.toCodewords(config.data);

  const blocks = [];
  let offset = 0;
  for (const blockSize of config.blocks) {
    const blockData = data.slice(offset, offset + blockSize);
    offset += blockSize;
    blocks.push({ data: blockData, ec: rsRemainder(blockData, config.ec) });
  }

  const codewords = [];
  const maxData = Math.max(...blocks.map((block) => block.data.length));
  for (let i = 0; i < maxData; i += 1) {
    for (const block of blocks) {
      if (i < block.data.length) codewords.push(block.data[i]);
    }
  }
  for (let i = 0; i < config.ec; i += 1) {
    for (const block of blocks) codewords.push(block.ec[i]);
  }
  return codewords;
}

function createMatrix(size) {
  return {
    modules: Array.from({ length: size }, () => new Array(size).fill(false)),
    reserved: Array.from({ length: size }, () => new Array(size).fill(false)),
  };
}

function setModule(matrix, x, y, dark, reserve = true) {
  if (x < 0 || y < 0 || y >= matrix.modules.length || x >= matrix.modules.length) return;
  matrix.modules[y][x] = Boolean(dark);
  if (reserve) matrix.reserved[y][x] = true;
}

function drawFinder(matrix, x, y) {
  for (let dy = -1; dy <= 7; dy += 1) {
    for (let dx = -1; dx <= 7; dx += 1) {
      const xx = x + dx;
      const yy = y + dy;
      const on = dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6 &&
        (dx === 0 || dx === 6 || dy === 0 || dy === 6 || (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4));
      setModule(matrix, xx, yy, on, true);
    }
  }
}

function drawAlignment(matrix, cx, cy) {
  for (let y = -2; y <= 2; y += 1) {
    for (let x = -2; x <= 2; x += 1) {
      const dist = Math.max(Math.abs(x), Math.abs(y));
      setModule(matrix, cx + x, cy + y, dist !== 1, true);
    }
  }
}

function drawFunctionPatterns(matrix, config) {
  const size = config.size;
  drawFinder(matrix, 0, 0);
  drawFinder(matrix, size - 7, 0);
  drawFinder(matrix, 0, size - 7);

  for (let i = 8; i < size - 8; i += 1) {
    const dark = i % 2 === 0;
    setModule(matrix, i, 6, dark, true);
    setModule(matrix, 6, i, dark, true);
  }

  for (const x of config.align) {
    for (const y of config.align) {
      if (matrix.reserved[y][x]) continue;
      drawAlignment(matrix, x, y);
    }
  }

  for (let i = 0; i < 8; i += 1) {
    if (i !== 6) {
      setModule(matrix, 8, i, false, true);
      setModule(matrix, i, 8, false, true);
    }
    setModule(matrix, size - 1 - i, 8, false, true);
    setModule(matrix, 8, size - 1 - i, false, true);
  }
  setModule(matrix, 8, size - 8, true, true);
}

function drawCodewords(matrix, codewords) {
  const bits = [];
  for (const codeword of codewords) {
    for (let i = 7; i >= 0; i -= 1) bits.push((codeword >>> i) & 1);
  }

  const size = matrix.modules.length;
  let bitIndex = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right -= 1;
    for (let vert = 0; vert < size; vert += 1) {
      const y = upward ? size - 1 - vert : vert;
      for (let dx = 0; dx < 2; dx += 1) {
        const x = right - dx;
        if (matrix.reserved[y][x]) continue;
        matrix.modules[y][x] = bitIndex < bits.length ? bits[bitIndex] === 1 : false;
        bitIndex += 1;
      }
    }
    upward = !upward;
  }
}

function maskBit(mask, x, y) {
  switch (mask) {
    case 0: return (x + y) % 2 === 0;
    case 1: return y % 2 === 0;
    case 2: return x % 3 === 0;
    case 3: return (x + y) % 3 === 0;
    default: return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0;
  }
}

function applyMask(matrix, mask) {
  const size = matrix.modules.length;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (!matrix.reserved[y][x] && maskBit(mask, x, y)) {
        matrix.modules[y][x] = !matrix.modules[y][x];
      }
    }
  }
}

function drawFormatBits(matrix, mask) {
  const size = matrix.modules.length;
  const ecl = 0b00;
  let data = (ecl << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i += 1) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const bits = ((data << 10) | (rem & 0x3ff)) ^ 0x5412;
  const bit = (i) => ((bits >>> i) & 1) === 1;

  for (let i = 0; i <= 5; i += 1) setModule(matrix, 8, i, bit(i), true);
  setModule(matrix, 8, 7, bit(6), true);
  setModule(matrix, 8, 8, bit(7), true);
  setModule(matrix, 7, 8, bit(8), true);
  for (let i = 9; i < 15; i += 1) setModule(matrix, 14 - i, 8, bit(i), true);
  for (let i = 0; i < 8; i += 1) setModule(matrix, size - 1 - i, 8, bit(i), true);
  for (let i = 8; i < 15; i += 1) setModule(matrix, 8, size - 15 + i, bit(i), true);
  setModule(matrix, 8, size - 8, true, true);
}

function qrSvg(text, pixelSize = 220) {
  const bytes = [...new TextEncoder().encode(text)];
  const version = chooseVersion(bytes);
  const config = QR_CONFIGS[version];
  const matrix = createMatrix(config.size);
  drawFunctionPatterns(matrix, config);
  drawCodewords(matrix, encodeData(text, config));
  const mask = 0;
  applyMask(matrix, mask);
  drawFormatBits(matrix, mask);

  const quiet = 4;
  const viewSize = config.size + quiet * 2;
  const cells = [];
  for (let y = 0; y < config.size; y += 1) {
    for (let x = 0; x < config.size; x += 1) {
      if (matrix.modules[y][x]) cells.push(`<rect x="${x + quiet}" y="${y + quiet}" width="1" height="1"/>`);
    }
  }
  return `
    <svg class="qr-svg" width="${pixelSize}" height="${pixelSize}" viewBox="0 0 ${viewSize} ${viewSize}" role="img" aria-label="QR code">
      <rect width="${viewSize}" height="${viewSize}" fill="#fff"/>
      <g fill="#000">${cells.join("")}</g>
    </svg>
  `;
}

function getPrototypeUrl() {
  const params = new URLSearchParams(window.location.search);
  const explicit = params.get("url");
  if (explicit) return explicit;
  const localPreviewUrl = "http://192.168.50.22:8000/";
  const localHosts = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0"]);
  if (window.location.protocol === "file:") return "https://trolleyloop-monash-prototype.vercel.app";
  if (localHosts.has(window.location.hostname)) return localPreviewUrl;
  return new URL("index.html", window.location.href).href.replace(/index\.html(?:[#?].*)?$/, "");
}

function renderQrs() {
  const url = getPrototypeUrl();
  document.querySelectorAll("[data-qr]").forEach((target) => {
    const size = Number(target.dataset.size || 220);
    try {
      target.innerHTML = qrSvg(url, size);
    } catch {
      target.textContent = "QR URL too long";
    }
  });
  const posterUrl = document.querySelector("#posterUrl");
  if (posterUrl) posterUrl.textContent = url.replace(/^https?:\/\//, "").replace(/\/$/, "");
}

const state = {
  deposit: 0,
  reward: 0,
  status: "Ready",
  holds: 0,
  exits: 0,
  returns: 0,
  overdue: 0,
  events: [],
};

function money(value) {
  return `$${value}`;
}

function setStatus(status, label) {
  state.status = status;
  const statusNode = document.querySelector("#appStatus");
  const labelNode = document.querySelector("#scanLabel");
  if (statusNode) statusNode.textContent = status;
  if (labelNode) labelNode.textContent = label;
}

function addEvent(text) {
  state.events.unshift(text);
  state.events = state.events.slice(0, 4);
}

function renderPrototype() {
  const deposit = document.querySelector("#depositAmount");
  const reward = document.querySelector("#rewardAmount");
  const log = document.querySelector("#eventLog");
  if (deposit) deposit.textContent = money(state.deposit);
  if (reward) reward.textContent = money(state.reward);
  if (log) {
    log.innerHTML = state.events.map((event) => `<li>${event}</li>`).join("");
  }
  const fields = {
    dashHolds: state.holds,
    dashExits: state.exits,
    dashReturns: state.returns,
    dashOverdue: state.overdue,
  };
  for (const [id, value] of Object.entries(fields)) {
    const node = document.querySelector(`#${id}`);
    if (node) node.textContent = value;
  }
}

function resetPrototype() {
  Object.assign(state, {
    deposit: 0,
    reward: 0,
    status: "Ready",
    holds: 0,
    exits: 0,
    returns: 0,
    overdue: 0,
    events: [],
  });
  setStatus("Ready", "Scan trolley tag");
  renderPrototype();
}

function handleAction(action) {
  if (action === "scan-trolley") {
    state.deposit = 100;
    state.holds = 1;
    state.overdue = 0;
    setStatus("Hold Active", "Trolley TL-104 linked");
    addEvent("Trolley TL-104 scanned. $100 deposit hold active.");
  }
  if (action === "exit-store") {
    if (!state.holds) handleAction("scan-trolley");
    state.exits = 1;
    state.overdue = 1;
    setStatus("In Use", "Exit scan recorded");
    addEvent("Exit point recorded trolley leaving the store.");
  }
  if (action === "return-trolley") {
    if (!state.holds) handleAction("scan-trolley");
    state.deposit = 0;
    state.reward = 3;
    state.returns = 1;
    state.overdue = 0;
    setStatus("Rewarded", "$3 reward confirmed");
    addEvent("Return station confirmed. Deposit released and $3 reward earned.");
  }
  if (action === "reset") resetPrototype();
  renderPrototype();
}

function bindPrototype() {
  document.querySelectorAll("[data-action]").forEach((button) => {
    button.addEventListener("click", () => handleAction(button.dataset.action));
  });
  renderPrototype();
}

document.addEventListener("DOMContentLoaded", () => {
  renderQrs();
  bindPrototype();
});
