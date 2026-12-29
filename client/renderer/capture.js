// 화면 캡처: 찍어 둔 화면을 그대로 깔고, 끌어서 고른 자리를 본 프로그램에 알린다(자르기는 main.js 가 원본으로)
'use strict';
const $ = (id) => document.getElementById(id);
let from = null, pixel = [1, 1], done = false;
const send = (rect) => { if (!done) { done = true; window.api.captureDone(rect); } };
const box = (e) => {
  const x = Math.max(0, Math.min(innerWidth, e.clientX)), y = Math.max(0, Math.min(innerHeight, e.clientY));
  return { x: Math.min(x, from.x), y: Math.min(y, from.y), w: Math.abs(x - from.x), h: Math.abs(y - from.y) };
};

window.api.captureImage().then(async (r) => {
  $('shot').src = URL.createObjectURL(new Blob([r.jpeg], { type: 'image/jpeg' }));
  await $('shot').decode();
  pixel = [r.width / innerWidth, r.height / innerHeight];
  window.api.captureReady();
}).catch(() => send(null));

addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return send(null); // 오른쪽 단추: 취소
  from = { x: e.clientX, y: e.clientY };
  document.body.setPointerCapture(e.pointerId);
});
addEventListener('pointermove', (e) => {
  if (!from) return;
  const b = box(e);
  $('shade').hidden = $('hint').hidden = true;
  $('sel').hidden = false;
  Object.assign($('sel').style, { left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px` });
  $('sel').classList.toggle('top', b.y < 34);
  $('size').textContent = `${Math.round(b.w * pixel[0])} × ${Math.round(b.h * pixel[1])}`;
});
addEventListener('pointerup', (e) => {
  if (!from) return;
  const b = box(e);
  from = null;
  if (b.w >= 5 && b.h >= 5) return send({ x: b.x / innerWidth, y: b.y / innerHeight, w: b.w / innerWidth, h: b.h / innerHeight });
  $('sel').hidden = true; // 끌지 않고 누르기만 했으면 다시 고르게
  $('shade').hidden = $('hint').hidden = false;
});
addEventListener('contextmenu', (e) => e.preventDefault());
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') send(null);
  else if (e.key === 'Enter') send({ x: 0, y: 0, w: 1, h: 1 });
});
