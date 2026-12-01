import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isAudioFile, isLyricFile, formatClock, parseTimeExpr,
  parseTimedLyrics, serializePickedLines, extractAudioMetadata,
} from '../src/media.js';

const enc = new TextEncoder();
const FAKE_JPEG = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0xFF, 0xD9]);
const FAKE_PNG = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x00]);

function concat(...arrays) {
  const total = arrays.reduce((s, a) => s + a.length, 0);
  const out = new Uint8Array(total);
  let p = 0;
  for (const a of arrays) { out.set(a, p); p += a.length; }
  return out;
}

function u32beBytes(n) {
  return new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
}

function u32leBytes(n) {
  return new Uint8Array([n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]);
}

function synchsafeBytes(n) {
  return new Uint8Array([(n >>> 21) & 0x7F, (n >>> 14) & 0x7F, (n >>> 7) & 0x7F, n & 0x7F]);
}

function mp4Box(type, ...children) {
  const body = concat(...children);
  const head = new Uint8Array(8);
  head.set(u32beBytes(8 + body.length), 0);
  for (let i = 0; i < 4; i += 1) head[4 + i] = type.charCodeAt(i);
  return concat(head, body);
}

function mp4DataAtom(typeInd, payloadBytes) {
  return mp4Box('data', u32beBytes(typeInd), new Uint8Array(4), payloadBytes);
}

describe('media: file detection & clock helpers', () => {
  it('recognises supported audio and lyric files', () => {
    assert.equal(isAudioFile({ name: 'song.m4a', type: '' }), true);
    assert.equal(isAudioFile({ name: 'track.FLAC', type: '' }), true);
    assert.equal(isAudioFile({ name: 'audio.mp3', type: 'audio/mpeg' }), true);
    assert.equal(isAudioFile({ name: 'cover.jpg', type: 'image/jpeg' }), false);
    assert.equal(isLyricFile({ name: 'song.ttml' }), true);
    assert.equal(isLyricFile({ name: 'song.LRC' }), true);
    assert.equal(isLyricFile({ name: 'notes.txt' }), false);
  });

  it('parses time expressions and formats clocks cleanly', () => {
    assert.equal(parseTimeExpr('01:42.500'), 102.5);
    assert.equal(parseTimeExpr('00:02:05.25'), 125.25);
    assert.equal(parseTimeExpr('98.4s'), 98.4);
    assert.equal(parseTimeExpr('1500ms'), 1.5);
    assert.equal(formatClock(102.9), '01:42');
    assert.equal(formatClock(3661), '1:01:01');
  });
});

describe('media: LRC & TTML structured lyric parsing', () => {
  it('pairs bilingual LRC lines sharing the same timestamp even when separated into two blocks', () => {
    const lrc = [
      '[ti:詩書きとコーヒー]',
      '[ar:ヨルシカ]',
      '[length:04:08]',
      '[00:18.20]わかんないよ わかんないよ',
      '[00:22.50]上手な歩き方も',
      '[00:26.80]さよならの言い方も',
      '[00:18.20]不明白啊 我不明白啊',
      '[00:22.50]//',
      '[00:26.80]就连道别的方式也是',
    ].join('\n');

    const res = parseTimedLyrics(lrc);
    assert.equal(res.format, 'lrc');
    assert.equal(res.title, '詩書きとコーヒー');
    assert.equal(res.artist, 'ヨルシカ');
    assert.equal(res.durationSec, 248);
    assert.equal(res.lines.length, 3);
    assert.deepEqual(res.lines[0], { o: 'わかんないよ わかんないよ', t: '不明白啊 我不明白啊', timeSec: 18.2 });
    assert.deepEqual(res.lines[1], { o: '上手な歩き方も', t: '', timeSec: 22.5 });
    assert.deepEqual(res.lines[2], { o: 'さよならの言い方も', t: '就连道别的方式也是', timeSec: 26.8 });
  });

  it('parses Apple Music official iTunesMetadata TTML with <translations> key mapping', () => {
    const ttml = `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" xmlns:ttm="http://www.w3.org/ns/ttml#metadata">
  <head>
    <metadata>
      <ttm:title>白ゆき</ttm:title>
      <iTunesMetadata>
        <translations>
          <translation type="subtitle" xml:lang="zh-Hans">
            <text for="L1">变得讨厌起来的东西是梦想与明天。</text>
            <text for="L2">能说出口的不过是膨胀的自尊心罢了</text>
          </translation>
        </translations>
      </iTunesMetadata>
    </metadata>
  </head>
  <body dur="04:12.000">
    <div>
      <p begin="00:21.400" end="00:26.000" itunes:key="L1"><span>嫌い</span><span>に</span><span>なったのは</span><span>夢と明日。</span></p>
      <p begin="00:26.500" end="00:31.200" itunes:key="L2">語れるものなんて肥大した自尊心だけ</p>
    </div>
  </body>
</tt>`;

    const res = parseTimedLyrics(ttml);
    assert.equal(res.format, 'ttml');
    assert.equal(res.title, '白ゆき');
    assert.equal(res.durationSec, 252);
    assert.equal(res.lines.length, 2);
    assert.deepEqual(res.lines[0], {
      o: '嫌いになったのは夢と明日。',
      t: '变得讨厌起来的东西是梦想与明天。',
      timeSec: 21.4,
    });
    assert.deepEqual(res.lines[1], {
      o: '語れるものなんて肥大した自尊心だけ',
      t: '能说出口的不过是膨胀的自尊心罢了',
      timeSec: 26.5,
    });
  });

  it('parses AMLL inline x-translation & strips x-roman while keeping English word spacing', () => {
    const ttml = `<tt><body dur="185s"><div>
      <p begin="12.5s" end="16.0s">
        <span>Don&apos;t</span> <span>look</span> <span>back</span>
        <span ttm:role="x-translation">不要回头</span>
        <span ttm:role="x-roman">dont look back</span>
      </p>
    </div></body></tt>`;
    const res = parseTimedLyrics(ttml);
    assert.equal(res.durationSec, 185);
    assert.deepEqual(res.lines, [{ o: "Don't look back", t: '不要回头', timeSec: 12.5 }]);
  });

  it('serializes non-contiguous picked lines into optimal parseMode without shifting', () => {
    const picked = [
      { o: '第一句', t: 'Line 1', timeSec: 10 },
      { o: '第三句（跳过了第二句）', t: '', timeSec: 25 },
      { o: '第五句', t: 'Line 5', timeSec: 40 },
    ];
    const partial = serializePickedLines(picked);
    assert.equal(partial.parseMode, 'blocks');
    assert.equal(partial.text, '第一句\nLine 1\n\n第三句（跳过了第二句）\n\n第五句\nLine 5');

    const fullBi = serializePickedLines([picked[0], picked[2]]);
    assert.equal(fullBi.parseMode, 'bilingual');
    assert.equal(fullBi.text, '第一句\nLine 1\n第五句\nLine 5');
  });
});

describe('media: binary audio container metadata extraction (M4A / MP3 / FLAC)', () => {
  it('extracts title, artist, cover, duration and TTML lyrics from M4A while skipping mdat', async () => {
    const ftyp = mp4Box('ftyp', enc.encode('M4A '), u32beBytes(0), enc.encode('M4A mp42'));
    const mdat = mp4Box('mdat', new Uint8Array(2048)); // audio payload skipped

    // mvhd v0: version/flags(4) + ctime(4) + mtime(4) + timescale(4)=1000 + duration(4)=248500 + rest(80)
    const mvhdBody = new Uint8Array(100);
    mvhdBody.set(u32beBytes(1000), 12);
    mvhdBody.set(u32beBytes(248500), 16);
    const mvhd = mp4Box('mvhd', mvhdBody);

    const ilst = mp4Box(
      'ilst',
      mp4Box('\xA9nam', mp4DataAtom(1, enc.encode('詩書きとコーヒー'))),
      mp4Box('\xA9ART', mp4DataAtom(1, enc.encode('ヨルシカ'))),
      mp4Box('covr', mp4DataAtom(13, FAKE_JPEG)),
      mp4Box('\xA9lyr', mp4DataAtom(1, enc.encode('[01:02.00]わかんないよ'))),
    );
    const meta = mp4Box('meta', new Uint8Array(4), ilst);
    const udta = mp4Box('udta', meta);
    const moov = mp4Box('moov', mvhd, udta);
    const m4a = concat(ftyp, mdat, moov);

    const res = await extractAudioMetadata(m4a);
    assert.equal(res.title, '詩書きとコーヒー');
    assert.equal(res.artist, 'ヨルシカ');
    assert.equal(res.durationSec, 248.5);
    assert.equal(res.lyrics, '[01:02.00]わかんないよ');
    assert.ok(res.coverBlob);
    assert.equal(res.coverBlob.type, 'image/jpeg');
    assert.equal(res.coverBlob.size, FAKE_JPEG.length);
  });

  it('extracts ID3v2.4 frames (TIT2, TPE1, TLEN, USLT, APIC) from MP3', async () => {
    function id3v24Frame(id, payload) {
      const head = new Uint8Array(10);
      for (let i = 0; i < 4; i += 1) head[i] = id.charCodeAt(i);
      head.set(synchsafeBytes(payload.length), 4);
      return concat(head, payload);
    }
    const tit2 = id3v24Frame('TIT2', concat(new Uint8Array([3]), enc.encode('白ゆき')));
    const tpe1 = id3v24Frame('TPE1', concat(new Uint8Array([3]), enc.encode('n-buna')));
    const tlen = id3v24Frame('TLEN', concat(new Uint8Array([3]), enc.encode('252000')));
    const uslt = id3v24Frame('USLT', concat(new Uint8Array([3]), enc.encode('jpn'), new Uint8Array([0]), enc.encode('[00:21.40]嫌いになったのは夢と明日。')));
    const apic = id3v24Frame('APIC', concat(new Uint8Array([0]), enc.encode('image/png'), new Uint8Array([0, 3, 0]), FAKE_PNG));

    const frames = concat(tit2, tpe1, tlen, uslt, apic);
    const id3Head = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, ...synchsafeBytes(frames.length)]);
    const mp3 = concat(id3Head, frames, new Uint8Array(256));

    const res = await extractAudioMetadata(mp3);
    assert.equal(res.title, '白ゆき');
    assert.equal(res.artist, 'n-buna');
    assert.equal(res.durationSec, 252);
    assert.equal(res.lyrics, '[00:21.40]嫌いになったのは夢と明日。');
    assert.ok(res.coverBlob);
    assert.equal(res.coverBlob.type, 'image/png');
  });

  it('extracts STREAMINFO duration, VORBIS_COMMENT and PICTURE from FLAC', async () => {
    // STREAMINFO (type 0, 34 bytes): 44100Hz (0x0AC44), totalSamples = 44100 * 195 = 8599500 (0x008337AC)
    const sinfo = new Uint8Array(34);
    const sr = 44100;
    const total = 44100 * 195;
    sinfo[10] = (sr >> 12) & 0xFF;
    sinfo[11] = (sr >> 4) & 0xFF;
    sinfo[12] = ((sr & 0x0F) << 4);
    sinfo.set(u32beBytes(total), 14);
    const b0 = concat(new Uint8Array([0x00, 0x00, 0x00, 34]), sinfo);

    // VORBIS_COMMENT (type 4)
    const vendor = enc.encode('reference');
    const comments = ['TITLE=晴る', 'ARTIST=ヨルシカ', 'LYRICS=[00:15.00]貴方は風のように'].map((c) => {
      const b = enc.encode(c);
      return concat(u32leBytes(b.length), b);
    });
    const vcBody = concat(u32leBytes(vendor.length), vendor, u32leBytes(comments.length), ...comments);
    const b4 = concat(new Uint8Array([0x04, (vcBody.length >> 16) & 255, (vcBody.length >> 8) & 255, vcBody.length & 255]), vcBody);

    // PICTURE (type 6, last block 0x86)
    const mime = enc.encode('image/jpeg');
    const picBody = concat(
      u32beBytes(3), u32beBytes(mime.length), mime,
      u32beBytes(0), new Uint8Array(16),
      u32beBytes(FAKE_JPEG.length), FAKE_JPEG,
    );
    const b6 = concat(new Uint8Array([0x86, (picBody.length >> 16) & 255, (picBody.length >> 8) & 255, picBody.length & 255]), picBody);

    const flac = concat(enc.encode('fLaC'), b0, b4, b6, new Uint8Array(512));
    const res = await extractAudioMetadata(flac);
    assert.equal(res.title, '晴る');
    assert.equal(res.artist, 'ヨルシカ');
    assert.equal(res.durationSec, 195);
    assert.equal(res.lyrics, '[00:15.00]貴方は風のように');
    assert.ok(res.coverBlob);
    assert.equal(res.coverBlob.type, 'image/jpeg');
  });
});
