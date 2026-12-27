(function (root) {
  const Salon = root.Salon || (root.Salon = {});

  // Standard QR Code (Model 2, Byte mode, Error Correction L) generator -> SVG.
  // Supports Versions 1..6 (up to 134 UTF-8 bytes), sufficient for salon queue URLs.
  const VERSIONS = [
    null,
    { v: 1, size: 21, dataCodewords: 19, ecPerBlock: 7, blocks: 1, align: [] },
    { v: 2, size: 25, dataCodewords: 34, ecPerBlock: 10, blocks: 1, align: [6, 18] },
    { v: 3, size: 29, dataCodewords: 55, ecPerBlock: 15, blocks: 1, align: [6, 22] },
    { v: 4, size: 33, dataCodewords: 80, ecPerBlock: 20, blocks: 1, align: [6, 26] },
    { v: 5, size: 37, dataCodewords: 108, ecPerBlock: 26, blocks: 1, align: [6, 30] },
    { v: 6, size: 41, dataCodewords: 136, ecPerBlock: 18, blocks: 2, align: [6, 34] },
  ];

  // GF(256) log/exp tables with primitive polynomial 0x11d
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  (() => {
    let x = 1;
    for (let i = 0; i < 255; i += 1) {
      EXP[i] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i += 1) EXP[i] = EXP[i - 255];
  })();

  const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

  function rsGenerator(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i += 1) {
      const next = new Array(poly.length + 1).fill(0);
      const root = EXP[i];
      for (let j = 0; j < poly.length; j += 1) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], root);
      }
      poly = next;
    }
    return poly;
  }

  function rsEncode(data, ecCount) {
    const gen = rsGenerator(ecCount);
    const buf = new Array(data.length + ecCount).fill(0);
    for (let i = 0; i < data.length; i += 1) buf[i] = data[i];
    for (let i = 0; i < data.length; i += 1) {
      const coef = buf[i];
      if (coef === 0) continue;
      for (let j = 0; j < gen.length; j += 1) {
        buf[i + j] ^= gfMul(gen[j], coef);
      }
    }
    return buf.slice(data.length);
  }

  function chooseVersion(byteLen) {
    for (let v = 1; v < VERSIONS.length; v += 1) {
      const capacityBits = VERSIONS[v].dataCodewords * 8;
      // 4-bit mode (0100) + 8-bit length + bytes + 4-bit terminator
      if (4 + 8 + byteLen * 8 <= capacityBits) return VERSIONS[v];
    }
    return VERSIONS[VERSIONS.length - 1];
  }

  function encodeData(text) {
    const bytes = new TextEncoder().encode(String(text || ''));
    const spec = chooseVersion(bytes.length);
    const bits = [];
    const pushBits = (val, count) => {
      for (let i = count - 1; i >= 0; i -= 1) bits.push((val >> i) & 1);
    };

    pushBits(0b0100, 4); // Byte mode
    pushBits(Math.min(bytes.length, spec.dataCodewords - 2), 8);
    for (let i = 0; i < bytes.length && bits.length + 8 <= spec.dataCodewords * 8; i += 1) {
      pushBits(bytes[i], 8);
    }
    const totalBits = spec.dataCodewords * 8;
    const term = Math.min(4, totalBits - bits.length);
    pushBits(0, term);
    while (bits.length % 8 !== 0) bits.push(0);

    const data = [];
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let j = 0; j < 8; j += 1) b = (b << 1) | bits[i + j];
      data.push(b);
    }
    const pads = [0xec, 0x11];
    let pIdx = 0;
    while (data.length < spec.dataCodewords) {
      data.push(pads[pIdx % 2]);
      pIdx += 1;
    }

    const blockSize = Math.floor(spec.dataCodewords / spec.blocks);
    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;
    for (let b = 0; b < spec.blocks; b += 1) {
      const slice = data.slice(offset, offset + blockSize);
      offset += blockSize;
      dataBlocks.push(slice);
      ecBlocks.push(rsEncode(slice, spec.ecPerBlock));
    }

    const codewords = [];
    for (let i = 0; i < blockSize; i += 1) {
      for (let b = 0; b < spec.blocks; b += 1) codewords.push(dataBlocks[b][i]);
    }
    for (let i = 0; i < spec.ecPerBlock; i += 1) {
      for (let b = 0; b < spec.blocks; b += 1) codewords.push(ecBlocks[b][i]);
    }

    const stream = [];
    for (const cw of codewords) {
      for (let bit = 7; bit >= 0; bit -= 1) stream.push((cw >> bit) & 1);
    }
    return { spec, stream };
  }

  function buildBaseMatrix(spec) {
    const n = spec.size;
    const modules = Array.from({ length: n }, () => new Int8Array(n).fill(-1));
    const isFunc = Array.from({ length: n }, () => new Uint8Array(n));

    const setMod = (r, c, val, func = true) => {
      if (r < 0 || c < 0 || r >= n || c >= n) return;
      modules[r][c] = val;
      if (func) isFunc[r][c] = 1;
    };

    const drawFinder = (r0, c0) => {
      for (let dr = -1; dr <= 7; dr += 1) {
        for (let dc = -1; dc <= 7; dc += 1) {
          const r = r0 + dr;
          const c = c0 + dc;
          if (r < 0 || c < 0 || r >= n || c >= n) continue;
          const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
          const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
          const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
          setMod(r, c, inOuter && (onBorder || inCenter) ? 1 : 0, true);
        }
      }
    };

    drawFinder(0, 0);
    drawFinder(0, n - 7);
    drawFinder(n - 7, 0);

    for (let i = 8; i < n - 8; i += 1) {
      setMod(6, i, i % 2 === 0 ? 1 : 0, true);
      setMod(i, 6, i % 2 === 0 ? 1 : 0, true);
    }

    if (spec.align.length) {
      for (const r of spec.align) {
        for (const c of spec.align) {
          if (isFunc[r][c]) continue;
          for (let dr = -2; dr <= 2; dr += 1) {
            for (let dc = -2; dc <= 2; dc += 1) {
              const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
              setMod(r + dr, c + dc, dark ? 1 : 0, true);
            }
          }
        }
      }
    }

    setMod(n - 8, 8, 1, true); // Dark module

    // Reserve format info cells
    for (let i = 0; i < 9; i += 1) {
      if (i !== 6) {
        isFunc[8][i] = 1;
        isFunc[i][8] = 1;
      }
    }
    for (let i = 0; i < 8; i += 1) {
      isFunc[8][n - 1 - i] = 1;
      isFunc[n - 1 - i][8] = 1;
    }

    return { modules, isFunc };
  }

  function applyDataAndMask(spec, stream, maskId) {
    const { modules, isFunc } = buildBaseMatrix(spec);
    const n = spec.size;
    let bitIdx = 0;
    let up = true;

    for (let right = n - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < n; vert += 1) {
        const r = up ? n - 1 - vert : vert;
        for (let dx = 0; dx < 2; dx += 1) {
          const c = right - dx;
          if (isFunc[r][c]) continue;
          let bit = bitIdx < stream.length ? stream[bitIdx] : 0;
          bitIdx += 1;
          let invert = false;
          if (maskId === 0) invert = (r + c) % 2 === 0;
          else if (maskId === 1) invert = r % 2 === 0;
          else if (maskId === 2) invert = c % 3 === 0;
          else if (maskId === 3) invert = (r + c) % 3 === 0;
          else if (maskId === 4) invert = (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
          else if (maskId === 5) invert = ((r * c) % 2 + (r * c) % 3) === 0;
          else if (maskId === 6) invert = (((r * c) % 2 + (r * c) % 3) % 2) === 0;
          else if (maskId === 7) invert = (((r + c) % 2 + (r * c) % 3) % 2) === 0;
          modules[r][c] = bit ^ (invert ? 1 : 0);
        }
      }
      up = !up;
    }

    // Format info: EC Level L (01) + maskId (3 bits) -> 15-bit BCH + XOR 0x5412
    const data5 = (0b01 << 3) | maskId;
    let rem = data5 << 10;
    for (let i = 14; i >= 10; i -= 1) {
      if ((rem >> i) & 1) rem ^= 0x537 << (i - 10);
    }
    const fmt = ((data5 << 10) | rem) ^ 0x5412;

    for (let i = 0; i <= 5; i += 1) modules[8][i] = (fmt >> (14 - i)) & 1;
    modules[8][7] = (fmt >> 8) & 1;
    modules[8][8] = (fmt >> 7) & 1;
    modules[7][8] = (fmt >> 6) & 1;
    for (let i = 9; i < 15; i += 1) modules[14 - i][8] = (fmt >> (14 - i)) & 1;

    for (let i = 0; i < 8; i += 1) modules[8][n - 1 - i] = (fmt >> i) & 1;
    for (let i = 0; i < 7; i += 1) modules[n - 1 - i][8] = (fmt >> (14 - i)) & 1;

    return modules;
  }

  function penaltyScore(modules) {
    const n = modules.length;
    let score = 0;
    for (let r = 0; r < n; r += 1) {
      let run = 1;
      for (let c = 1; c < n; c += 1) {
        if (modules[r][c] === modules[r][c - 1]) run += 1;
        else {
          if (run >= 5) score += run - 2;
          run = 1;
        }
      }
      if (run >= 5) score += run - 2;
    }
    for (let c = 0; c < n; c += 1) {
      let run = 1;
      for (let r = 1; r < n; r += 1) {
        if (modules[r][c] === modules[r - 1][c]) run += 1;
        else {
          if (run >= 5) score += run - 2;
          run = 1;
        }
      }
      if (run >= 5) score += run - 2;
    }
    for (let r = 0; r < n - 1; r += 1) {
      for (let c = 0; c < n - 1; c += 1) {
        const v = modules[r][c];
        if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) score += 3;
      }
    }
    return score;
  }

  function encodeMatrix(text) {
    const { spec, stream } = encodeData(text);
    let best = null;
    let bestScore = Infinity;
    for (let mask = 0; mask < 8; mask += 1) {
      const m = applyDataAndMask(spec, stream, mask);
      const s = penaltyScore(m);
      if (s < bestScore) {
        bestScore = s;
        best = m;
      }
    }
    return best;
  }

  function renderSvg(text, { margin = 2, sizePx = 220, fg = '#0a0a0b', bg = '#ffffff' } = {}) {
    const matrix = encodeMatrix(text);
    const n = matrix.length;
    const total = n + margin * 2;
    let d = '';
    for (let r = 0; r < n; r += 1) {
      for (let c = 0; c < n; c += 1) {
        if (matrix[r][c] === 1) {
          d += `M${c + margin},${r + margin}h1v1h-1z`;
        }
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${sizePx}" height="${sizePx}" shape-rendering="crispEdges" role="img" aria-label="QR Code"><rect width="${total}" height="${total}" fill="${bg}"/><path d="${d}" fill="${fg}"/></svg>`;
  }

  Salon.qr = { encodeMatrix, renderSvg };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Salon.qr;
  }
})(globalThis);
