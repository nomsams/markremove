// Lightweight metadata inspector for JPEG / PNG / WebP. Read-only: stripping is done by re-encoding via canvas.
(function () {
  const AI_PATTERNS = [
    [/trainedAlgorithmicMedia|compositeWithTrainedAlgorithmicMedia|algorithmicMedia/i, 'IPTC digital source type: AI-generated'],
    [/c2pa|jumbf|contentauth/i, 'C2PA / Content Credentials'],
    [/Made with Google AI|Google AI|Gemini|Imagen/i, 'Google AI marker'],
    [/OpenAI|DALL[-·\s]?E|ChatGPT|GPT-?4o|gpt-image/i, 'OpenAI marker'],
    [/Midjourney/i, 'Midjourney marker'],
    [/Adobe Firefly|firefly/i, 'Adobe Firefly marker'],
    [/Stable ?Diffusion|Steps: \d+, Sampler|negative_prompt/i, 'Stable Diffusion parameters'],
    [/Microsoft Designer|Bing Image Creator|InvisMark/i, 'Microsoft AI marker'],
  ];
  const dec = (u8) => { let s = ''; for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]); return s; };
  const ascii = (u8, o, n) => dec(u8.subarray(o, o + n));

  function scanAI(text, out, seen) {
    for (const [re, label] of AI_PATTERNS) if (re.test(text) && !seen.has(label)) { seen.add(label); out.push({ label, ai: true }); }
  }

  function jpeg(u8, items, seen) {
    let o = 2;
    while (o + 4 < u8.length && u8[o] === 0xff) {
      const m = u8[o + 1];
      if (m === 0xda || m === 0xd9) break;
      const len = (u8[o + 2] << 8) | u8[o + 3];
      const seg = u8.subarray(o + 4, o + 2 + len);
      const head = dec(seg.subarray(0, 32));
      if (m === 0xe1 && head.startsWith('Exif')) items.push({ label: 'EXIF (' + len + ' B)' });
      else if (m === 0xe1 && head.startsWith('http://ns.adobe.com/xap')) { items.push({ label: 'XMP (' + len + ' B)' }); scanAI(dec(seg), items, seen); }
      else if (m === 0xeb) { items.push({ label: 'JUMBF / C2PA segment (' + len + ' B)', ai: true }); scanAI(dec(seg), items, seen); }
      else if (m === 0xed && head.startsWith('Photoshop')) { items.push({ label: 'IPTC / Photoshop (' + len + ' B)' }); scanAI(dec(seg), items, seen); }
      else if (m === 0xfe) { items.push({ label: 'JPEG comment' }); scanAI(dec(seg), items, seen); }
      o += 2 + len;
    }
  }

  async function inflate(bytes) {
    try {
      const ds = new DecompressionStream('deflate');
      const r = new Response(new Blob([bytes]).stream().pipeThrough(ds));
      return new Uint8Array(await r.arrayBuffer());
    } catch (e) { return null; }
  }

  async function png(u8, items, seen) {
    let o = 8;
    while (o + 8 <= u8.length) {
      const len = ((u8[o] << 24) | (u8[o + 1] << 16) | (u8[o + 2] << 8) | u8[o + 3]) >>> 0;
      const type = ascii(u8, o + 4, 4);
      const data = u8.subarray(o + 8, o + 8 + len);
      if (type === 'eXIf') items.push({ label: 'EXIF (' + len + ' B)' });
      else if (type === 'caBX') { items.push({ label: 'C2PA manifest chunk caBX (' + len + ' B)', ai: true }); scanAI(dec(data), items, seen); }
      else if (type === 'tEXt' || type === 'iTXt' || type === 'zTXt') {
        let z = data.indexOf(0);
        const key = dec(data.subarray(0, z < 0 ? 0 : z));
        let text = '';
        if (type === 'tEXt') text = dec(data.subarray(z + 1));
        else if (type === 'iTXt') text = dec(data.subarray(z + 1));
        else { const inf = await inflate(data.subarray(z + 2)); text = inf ? dec(inf) : ''; }
        items.push({ label: (key.startsWith('XML:com.adobe.xmp') ? 'XMP' : 'Text chunk "' + key + '"') });
        scanAI(key + ' ' + text, items, seen);
      }
      if (type === 'IEND') break;
      o += 12 + len;
    }
  }

  function webp(u8, items, seen) {
    let o = 12;
    while (o + 8 <= u8.length) {
      const type = ascii(u8, o, 4);
      const len = u8[o + 4] | (u8[o + 5] << 8) | (u8[o + 6] << 16) | (u8[o + 7] << 24);
      const data = u8.subarray(o + 8, o + 8 + len);
      if (type === 'EXIF') items.push({ label: 'EXIF (' + len + ' B)' });
      else if (type === 'XMP ') { items.push({ label: 'XMP (' + len + ' B)' }); scanAI(dec(data), items, seen); }
      else if (type === 'C2PA') { items.push({ label: 'C2PA chunk (' + len + ' B)', ai: true }); scanAI(dec(data), items, seen); }
      o += 8 + len + (len & 1);
    }
  }

  window.inspectMetadata = async function (buf) {
    const u8 = new Uint8Array(buf);
    const items = [], seen = new Set();
    let format = 'unknown';
    if (u8[0] === 0xff && u8[1] === 0xd8) { format = 'JPEG'; jpeg(u8, items, seen); }
    else if (u8[0] === 0x89 && ascii(u8, 1, 3) === 'PNG') { format = 'PNG'; await png(u8, items, seen); }
    else if (ascii(u8, 0, 4) === 'RIFF' && ascii(u8, 8, 4) === 'WEBP') { format = 'WebP'; webp(u8, items, seen); }
    return { format, items };
  };
})();
