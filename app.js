const lrpFileEl = document.getElementById('lrpFile');
const lrrFileEl = document.getElementById('lrrFile');
const pkgFileEl = document.getElementById('pkgFile');
const convertBtn = document.getElementById('convertBtn');
const sampleBtn = document.getElementById('sampleBtn');
const todayBtn = document.getElementById('todayBtn');
const outputDateEl = document.getElementById('outputDate');
const logBox = document.getElementById('logBox');
const statusBadge = document.getElementById('statusBadge');

const MULTISPACE_RE = /\s+/g;
const DATE_RE = /\d{2}-\d{2}-\d{2}/;
const ROOM_ABC_RE = /\b([ABC])\s*[-_ ]?\s*(\d{2,4})\b/i;
const ROOM_5XXX_RE = /\b(5\d{3})\b/;
const ROOM_LINE_LRP_RE = /^(?<room>[ABC]\d{3})\b/;
const ROOM_LINE_LRR_RE = /^(?<room>5\d{3})\b/;
const ROOM_LINE_ANY_RE = /^(?<room>(?:[ABC]\d{3}|5\d{3}))\b/i;
const ROOM_LINE_FORECAST_RE = /^(?<room>[ABC]\d{3})\b/;
const TITLE_SUFFIX_RE = /,\s*(MR|MRS|MS|MISS|KHUN|MSTR|MASTER|MISTER)\.?$/i;
const COMPANY_START_RE = /^(?:T-|S-|C-)\s*/;
// RO/RB detection must be strict.
// Old versions scanned free text with broad regex, so unrelated words / comments in the same PDF block
// could accidentally affect the result. This version tokenizes the rate/status codes first.
const RATE_CODE_RO_TOKENS = new Set(['RO', 'OTARO', 'OTARO*', 'OTADRO', 'DIRRO', 'BFRRO', 'LSTOFRO', 'DIS30DRO']);
const RATE_CODE_RB_TOKENS = new Set(['RB', 'OTASRB', 'DIRRB', 'EXDIRRB', 'TWSRB', 'RELOCATEDRB']);
const STATUS_TOKEN_RE = /[A-Z0-9][A-Z0-9_\/*-]*\*?/gi;
const COMMENT_PREFIXES = ['RES. COMMENTS:', 'CASHIERING', 'GENERAL', 'RESERVATION', 'IN-HOUSE', 'IN HOUSE'];
const HEADER_SKIP_PREFIXES = [
  'WANDA VISTA RESORT PHUKET ISLAND LAYA',
  'LAYA RESORT & RESIDENCES',
  'GUESTS INH - BY ROOM',
  'PACKAGE FORECAST - HALF BOARD / INCLUSIVE - DETAILED - DETAILED',
  'ROOM NAME COMPANY ARR. DEP. ROOM ADL. CHL. PAY RATE',
  'NO. TRAVEL AGENT DATE DATE TYPE MTH. CODE',
  'VIP BLOCK CODE SOURCE EDT',
  'ROOM ROOM RTC CONF. NAME ARRIVAL DEPARTURE RESV. ADL. CHL. RATE PACKAGE',
  'NO. TYPE NO. DATE DATE STATUS CODE CODES',
  'FILTER ROOM CLASS',
  'MEMBERSHIP TYPE',
  'INCLUDE NO-POST FLAG',
  'COMMENT TYPE',
  'INCLUDING INTERNAL NOTES',
  'SORT ORDER ROOM NO',
  'FILTER OUTPUT DETAILED',
  'FROM DATE ',
  'PKG. FORECAST GROUP'
];
const HEADER_SKIP_CONTAINS = [' PAGE ', ' GIBYROOM', ' PKGFORECAST'];
const NOISE_EXACT = new Set(['01:55', '02:00', '02:14', 'ME', 'V3']);
const EXCLUDED_NAME_CHUNKS = new Set(['RES. COMMENTS:', 'CASHIERING', 'GENERAL', 'RESERVATION', 'IN-HOUSE', 'IN HOUSE', 'FILTER', 'PAGE', 'GIBYROOM', 'PKGFORECAST', 'MANAGEMENT']);
const PACKAGE_CODE_TOKEN_RE = /\b[A-Z0-9_]+(?:,[A-Z0-9_]+)*\b/g;
const PACKAGE_CODE_EXCLUDE = new Set([
  'KNDL','KNSP','TNSP','KNDP','TNDL','TNDP','KNEZ','KNEX','RTC','CKIN','GDEP','TA','N6PM','COMP','WHOLESALE',
  'OTASRB','OTADRO','EXDIRRB','DIRRB','DIRRO','RELOCATEDRB','BFRRO','LSTOFRO','DIS30DRO','ROOM','TYPE','CONF','NO','NAME',
  'ARRIVAL','DATE','DEPARTURE','RESV','STATUS','ADL','CHL','RATE','CODE','PACKAGE','CODES','PAGE'
]);

function normalizeSpace(text) {
  return String(text || '').replace(MULTISPACE_RE, ' ').trim();
}

function setStatus(mode, text) {
  statusBadge.className = `status-badge ${mode}`;
  statusBadge.textContent = text;
}

function log(message) {
  const time = new Date().toLocaleTimeString('th-TH', { hour12: false });
  logBox.textContent += `[${time}] ${message}\n`;
  logBox.scrollTop = logBox.scrollHeight;
}

function clearLog() {
  logBox.textContent = '';
}

function todayYmd() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function ymdToCompact(ymd) {
  return (ymd || todayYmd()).replaceAll('-', '');
}

outputDateEl.value = todayYmd();
setStatus('idle', 'พร้อมใช้งาน');
log('หน้าเว็บพร้อมใช้งาน');

function canonicalLrrRoom(rawRoom) {
  const roomNo = String(rawRoom || '').trim();
  if (!/^5\d{3}$/.test(roomNo)) return null;

  // New file 6 / LRR mapping from May 2026 onward:
  // 5001-5012 are Residence LD rooms => LD01-LD12
  // all other 5xxx rooms become Dxxx, e.g. 5101 => D101, 5525 => D525
  const n = Number(roomNo);
  if (n >= 5001 && n <= 5012) {
    return `LD${String(n - 5000).padStart(2, '0')}`;
  }
  return `D${roomNo.slice(1)}`;
}

function canonicalRoomFromText(text, sourceType) {
  const s = normalizeSpace(text).toUpperCase();
  if (!s) return null;
  if (['LRP', 'FORECAST', 'ANY'].includes(sourceType)) {
    const m = s.match(ROOM_ABC_RE);
    if (m) return `${m[1].toUpperCase()}${m[2].padStart(3, '0').slice(-3)}`;
  }
  if (['LRR', 'ANY'].includes(sourceType)) {
    const m = s.match(ROOM_5XXX_RE);
    if (m) return canonicalLrrRoom(m[1]);
  }
  return null;
}

function normalizeNameForMatch(name) {
  return normalizeSpace(name).toUpperCase().replace(/[^A-Z0-9ก-๙]/g, '');
}

function cleanGuestName(text) {
  let s = normalizeSpace(text);
  if (!s) return '';
  s = s.replace(/^\*+/, '').trim();
  s = s.replace(/\b(?:Res\.? Comments?:|Cashiering|General|Reservation|In-house|In House)\b.*$/i, '').trim();
  return normalizeSpace(s);
}

function isHeaderOrFooter(line) {
  const s = normalizeSpace(line);
  const su = s.toUpperCase();
  if (!s) return true;
  if (NOISE_EXACT.has(su)) return true;
  if (/^\d{1,2}$/.test(su)) return true;
  if (HEADER_SKIP_PREFIXES.some(prefix => su.startsWith(prefix))) return true;
  if (HEADER_SKIP_CONTAINS.some(token => (` ${su} `).includes(token))) return true;
  return false;
}

function blockStarterRegex(sourceType) {
  if (sourceType === 'LRP') return ROOM_LINE_LRP_RE;
  if (sourceType === 'LRR') return ROOM_LINE_LRR_RE;
  if (sourceType === 'ANY') return ROOM_LINE_ANY_RE;
  return ROOM_LINE_FORECAST_RE;
}

function groupPdfBlocks(lines, sourceType) {
  const starter = blockStarterRegex(sourceType);
  const blocks = [];
  let current = null;
  for (const rawLine of lines) {
    const line = normalizeSpace(rawLine);
    if (isHeaderOrFooter(line)) continue;
    if (starter.test(line)) {
      if (current) blocks.push(current);
      current = [line];
    } else if (current) {
      current.push(line);
    }
  }
  if (current) blocks.push(current);
  return blocks;
}

function cleanStatusToken(token) {
  return String(token || '')
    .toUpperCase()
    .replace(/^[^A-Z0-9]+/, '')
    .replace(/[^A-Z0-9*]+$/, '')
    .trim();
}

function splitStatusToken(token) {
  return cleanStatusToken(token)
    .split(/[\/,]+/)
    .map(cleanStatusToken)
    .filter(Boolean);
}

function classifyStatusToken(token) {
  const t = cleanStatusToken(token);
  if (!t) return '';
  if (RATE_CODE_RO_TOKENS.has(t)) return 'RO';
  if (RATE_CODE_RB_TOKENS.has(t)) return 'RB';

  // Accept real-looking rate codes that end with RO/RB, but not normal short words.
  // This keeps OTARO / DIRRO / DIS30DRO / custom hotel rate codes working,
  // while avoiding false positives from words that merely contain RO/RB such as GROUP.
  if (t.length >= 5 && /RO\*?$/.test(t)) return 'RO';
  if (t.length >= 5 && /RB$/.test(t)) return 'RB';
  return '';
}

function extractStatusCandidates(text) {
  const s = normalizeSpace(text).toUpperCase();
  const candidates = [];
  const matches = s.matchAll(STATUS_TOKEN_RE);
  for (const match of matches) {
    const raw = match[0];
    for (const token of splitStatusToken(raw)) {
      const status = classifyStatusToken(token);
      if (status) candidates.push({ status, token, index: match.index ?? 0 });
    }
  }
  return candidates;
}

function statusFromText(text) {
  const candidates = extractStatusCandidates(text);
  if (!candidates.length) return { status: 'RB', explicit: false, token: '' };

  candidates.sort((a, b) => a.index - b.index);
  const first = candidates[0];
  return { status: first.status, explicit: true, token: first.token };
}

function findCutIndexForName(text) {
  const candidates = [];
  const mDate = text.match(DATE_RE);
  if (mDate) candidates.push(mDate.index);
  const mCompany = text.match(/\s(?:T-|S-|C-)\s*/);
  if (mCompany) candidates.push(mCompany.index);
  return candidates.length ? Math.min(...candidates) : text.length;
}

function looksLikeNameFragment(line) {
  const s = normalizeSpace(line);
  const su = s.toUpperCase();
  if (!s || isHeaderOrFooter(s) || EXCLUDED_NAME_CHUNKS.has(su)) return false;
  if (COMMENT_PREFIXES.some(prefix => su.startsWith(prefix))) return false;
  if (COMPANY_START_RE.test(s)) return false;
  if (s.startsWith('(') || DATE_RE.test(s)) return false;
  if (su.includes('/RO') || su.includes('/RB') || su === 'RO' || su === 'RB') return false;
  if (s.split(' ').length > 5) return false;
  return /[A-Za-zก-๙]/.test(s) && (s.includes(',') || TITLE_SUFFIX_RE.test(s));
}

function extractNameFromGuestBlock(lines) {
  let first = normalizeSpace(lines[0]).replace(/^(?:[ABC]\d{3}|5\d{3})\s+/, '');
  const cut = findCutIndexForName(first);
  let name = first.slice(0, cut).trim();
  for (const extra of lines.slice(1, 4)) {
    if (TITLE_SUFFIX_RE.test(name)) break;
    if (looksLikeNameFragment(extra)) name = `${name} ${extra}`.trim();
    else break;
  }
  return cleanGuestName(name);
}

async function extractPdfLines(file) {
  const buffer = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: buffer }).promise;
  const lines = [];
  for (let pageNum = 1; pageNum <= pdf.numPages; pageNum += 1) {
    const page = await pdf.getPage(pageNum);
    const content = await page.getTextContent();
    const items = content.items
      .map(item => ({ str: normalizeSpace(item.str), x: item.transform[4], y: item.transform[5] }))
      .filter(item => item.str);

    items.sort((a, b) => {
      if (Math.abs(b.y - a.y) > 2.5) return b.y - a.y;
      return a.x - b.x;
    });

    const grouped = [];
    for (const item of items) {
      const last = grouped[grouped.length - 1];
      if (!last || Math.abs(last.y - item.y) > 2.5) {
        grouped.push({ y: item.y, items: [item] });
      } else {
        last.items.push(item);
      }
    }

    for (const row of grouped) {
      row.items.sort((a, b) => a.x - b.x);
      const line = normalizeSpace(row.items.map(i => i.str).join(' '));
      if (line) lines.push(line);
    }
  }
  return lines;
}

function parseGuestPdfLines(lines, sourceType) {
  const blocks = groupPdfBlocks(lines, sourceType);
  const records = [];

  for (const block of blocks) {
    const room = canonicalRoomFromText(block[0], sourceType);
    if (!room) continue;
    const statusInfo = statusFromText(block.join(' | '));
    const guestName = extractNameFromGuestBlock(block);
    records.push({
      room,
      guest_name: guestName,
      status: statusInfo.status,
      explicit_status: statusInfo.explicit,
      status_token: statusInfo.token || '',
      source: sourceType,
      block_text: block.join(' | ')
    });
  }

  for (let i = 0; i < records.length;) {
    const room = records[i].room;
    let j = i + 1;
    while (j < records.length && records[j].room === room) j += 1;
    const run = records.slice(i, j);
    const explicit = run.filter(r => r.explicit_status).map(r => r.status);
    if (explicit.length) {
      const roomStatus = explicit[0];
      const firstToken = run.find(r => r.explicit_status && r.status === roomStatus)?.status_token || '';
      run.forEach(r => {
        r.status = roomStatus;
        if (!r.status_token) r.status_token = firstToken;
      });
    }
    i = j;
  }

  return sourceType === 'LRP' ? records.filter(r => /^[ABC]/.test(r.room)) : records;
}

function detectPackageCodes(text) {
  const matches = normalizeSpace(text).toUpperCase().match(PACKAGE_CODE_TOKEN_RE) || [];
  const picked = [];
  for (const token of matches) {
    if (PACKAGE_CODE_EXCLUDE.has(token)) continue;
    const subTokens = token.split(',').filter(Boolean);
    for (const sub of subTokens) {
      if (PACKAGE_CODE_EXCLUDE.has(sub)) continue;
      const good = sub.includes('_') || /^BNILL\d*$/.test(sub) || /^(BCOM|HB[A-Z0-9_]*|FB[A-Z0-9_]*|BB[A-Z0-9_]*|AI[A-Z0-9_]*|AIP[A-Z0-9_]*)$/.test(sub);
      if (good && !picked.includes(sub)) picked.push(sub);
    }
  }
  return picked.join(',');
}

function parsePackageForecastPdfLines(lines) {
  const blocks = groupPdfBlocks(lines, 'FORECAST');
  const records = [];
  for (const block of blocks) {
    const room = canonicalRoomFromText(block[0], 'FORECAST');
    if (!room) continue;
    const guestName = extractNameFromGuestBlock(block);
    const packageCode = detectPackageCodes(block.join(' | '));
    if (!packageCode) continue;
    records.push({ room, guest_name: guestName, package_code: packageCode });
  }
  return records;
}

function buildPackageIndex(packageRows) {
  const byRoom = new Map();
  const byName = new Map();
  for (const row of packageRows) {
    const room = row.room || '';
    const nameKey = normalizeNameForMatch(row.guest_name || '');
    const codes = String(row.package_code || '').split(',').map(s => s.trim()).filter(Boolean);
    if (room) {
      const arr = byRoom.get(room) || [];
      for (const code of codes) if (!arr.includes(code)) arr.push(code);
      byRoom.set(room, arr);
    }
    if (nameKey) {
      const arr = byName.get(nameKey) || [];
      for (const code of codes) if (!arr.includes(code)) arr.push(code);
      byName.set(nameKey, arr);
    }
  }
  return { byRoom, byName };
}

function roomSortInfo(room) {
  const s = String(room || '').toUpperCase();
  const order = { A: 1, B: 2, C: 3, LD: 4, D: 5 };
  if (s.startsWith('LD')) return { group: order.LD, no: Number(s.slice(2)) || 0 };
  const prefix = s[0] || 'Z';
  return { group: order[prefix] || 99, no: Number(s.slice(1)) || 0 };
}


function splitGuestRowsByBuilding(rows) {
  const lrpRows = [];
  const lrrRows = [];
  for (const row of rows) {
    const room = String(row.room || '').toUpperCase();
    if (/^[ABC]/.test(room)) lrpRows.push({ ...row, source: row.source || 'LRP' });
    else if (/^(?:LD|D)/.test(room)) lrrRows.push({ ...row, source: row.source || 'LRR' });
  }
  return { lrpRows, lrrRows };
}

function summarizeRooms(rows) {
  const rooms = [...new Set(rows.map(r => r.room).filter(Boolean))].sort((a, b) => {
    const ar = roomSortInfo(a);
    const br = roomSortInfo(b);
    if (ar.group !== br.group) return ar.group - br.group;
    return ar.no - br.no;
  });
  if (!rooms.length) return '-';
  const firstRooms = rooms.slice(0, 12).join(', ');
  return rooms.length > 12 ? `${firstRooms}, ...` : firstRooms;
}

function mergeRecords(lrpRows, lrrRows, packageRows) {
  const guestRows = [...lrpRows, ...lrrRows];
  const { byRoom, byName } = buildPackageIndex(packageRows);
  const seen = new Set();
  const merged = [];

  for (const row of guestRows) {
    const room = row.room;
    const name = cleanGuestName(row.guest_name || '');
    const nameKey = normalizeNameForMatch(name);
    const pkg = (byRoom.get(room) || byName.get(nameKey) || []).join(',');
    const sig = `${room}__${name.toUpperCase()}__${row.status}__${pkg}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    merged.push({
      'Room': room,
      'Guest Name': name,
      'RO/RB': row.status,
      'Package Code': pkg
    });
  }

  merged.sort((a, b) => {
    const ar = roomSortInfo(a.Room);
    const br = roomSortInfo(b.Room);
    if (ar.group !== br.group) return ar.group - br.group;
    if (ar.no !== br.no) return ar.no - br.no;
    return a['Guest Name'].localeCompare(b['Guest Name']);
  });

  return merged;
}

function downloadWorkbook(rows, fileName) {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(rows);
  ws['!cols'] = [
    { wch: 10 },
    { wch: 34 },
    { wch: 10 },
    { wch: 20 }
  ];
  XLSX.utils.book_append_sheet(wb, ws, 'IHN');
  XLSX.writeFile(wb, fileName);
}

async function runConvert() {
  const lrpFile = lrpFileEl.files[0];
  const lrrFile = lrrFileEl.files[0];
  const pkgFile = pkgFileEl.files[0];

  if (!lrpFile || !lrrFile || !pkgFile) {
    alert('กรุณาเลือกไฟล์ PDF ให้ครบทั้ง 3 ไฟล์ก่อน');
    return;
  }

  clearLog();
  setStatus('busy', 'กำลังประมวลผล');
  convertBtn.disabled = true;

  try {
    log(`เริ่มอ่านไฟล์: ${lrpFile.name}`);
    const lrpLines = await extractPdfLines(lrpFile);
    log(`อ่านได้ ${lrpLines.length} บรรทัด`);

    log(`เริ่มอ่านไฟล์: ${lrrFile.name}`);
    const lrrLines = await extractPdfLines(lrrFile);
    log(`อ่านได้ ${lrrLines.length} บรรทัด`);

    log(`เริ่มอ่านไฟล์: ${pkgFile.name}`);
    const pkgLines = await extractPdfLines(pkgFile);
    log(`อ่านได้ ${pkgLines.length} บรรทัด`);

    // Read both Guests INH files in auto mode so the converter still works if files are selected in the wrong slot
    // or if the LRR file 6 changes its leading room number format again.
    const guestRowsFile1 = parseGuestPdfLines(lrpLines, 'ANY');
    const guestRowsFile2 = parseGuestPdfLines(lrrLines, 'ANY');
    const allGuestRows = [...guestRowsFile1, ...guestRowsFile2];
    const { lrpRows, lrrRows } = splitGuestRowsByBuilding(allGuestRows);
    const pkgRows = parsePackageForecastPdfLines(pkgLines);

    log(`Guests file 1 records: ${guestRowsFile1.length} | rooms: ${summarizeRooms(guestRowsFile1)}`);
    log(`Guests file 2 records: ${guestRowsFile2.length} | rooms: ${summarizeRooms(guestRowsFile2)}`);
    log(`LRP A/B/C records: ${lrpRows.length}`);
    log(`LRR D/LD records: ${lrrRows.length} | rooms: ${summarizeRooms(lrrRows)}`);
    log(`Package records: ${pkgRows.length}`);

    if (!lrrRows.length) {
      log('WARNING: ไม่พบห้อง D/LD จากไฟล์ Guests INH ตรวจสอบว่าใช้ไฟล์ 6 LRR รูปแบบล่าสุด หรือกด Ctrl+F5 เพื่อล้าง cache หลังอัปเดตไฟล์');
    }

    const merged = mergeRecords(lrpRows, lrrRows, pkgRows);
    log(`รวมข้อมูลสำเร็จ: ${merged.length} รายการ`);

    const fileName = `IHN_${ymdToCompact(outputDateEl.value)}.xlsx`;
    downloadWorkbook(merged, fileName);
    log(`สร้างไฟล์สำเร็จ: ${fileName}`);
    setStatus('ok', 'แปลงไฟล์สำเร็จ');
  } catch (error) {
    console.error(error);
    log(`ERROR: ${error.message || error}`);
    setStatus('error', 'เกิดข้อผิดพลาด');
    alert(`แปลงไฟล์ไม่สำเร็จ\n\n${error.message || error}`);
  } finally {
    convertBtn.disabled = false;
  }
}

convertBtn.addEventListener('click', runConvert);

todayBtn.addEventListener('click', () => {
  outputDateEl.value = todayYmd();
  log('ตั้งวันที่ไฟล์เป็นวันนี้');
});

sampleBtn.addEventListener('click', () => {
  lrpFileEl.value = '';
  lrrFileEl.value = '';
  pkgFileEl.value = '';
  outputDateEl.value = todayYmd();
  clearLog();
  setStatus('idle', 'พร้อมใช้งาน');
  log('ล้างค่าหน้าเว็บเรียบร้อย');
});
