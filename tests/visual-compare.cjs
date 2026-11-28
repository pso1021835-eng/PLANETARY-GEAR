// 기준(전) / 현재(후) 화면을 위아래로 붙이고 일부를 확대한 비교 이미지를 만든다 (사용자 판정용).
//   node tests/visual-compare.cjs <화면이름> [x,y,w,h 확대영역] [출력경로]
const { PNG } = require('pngjs');
const fs = require('node:fs');
const path = require('node:path');
const [name, crop = '0,0,1920,1080', out] = process.argv.slice(2);
const dir = path.join(__dirname, 'visual');
const a = PNG.sync.read(fs.readFileSync(path.join(dir, name + '.png')));
const b = PNG.sync.read(fs.readFileSync(path.join(dir, 'diff', name + '.actual.png')));
const [x, y, w, h] = crop.split(',').map(Number);
const res = new PNG({ width: w, height: h * 2 + 8 });
res.data.fill(255);
for (const [src, oy] of [[a, 0], [b, h + 8]]) for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
  const si = ((y + r) * src.width + (x + c)) * 4, di = ((oy + r) * w + c) * 4;
  src.data.copy(res.data, di, si, si + 4);
}
const dest = out || path.join(dir, 'diff', name + '.compare.png');
fs.writeFileSync(dest, PNG.sync.write(res));
console.log(dest);
