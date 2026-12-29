// 알림 팝업: 아래에서 올라와 정한 시간만큼 머문 뒤 내려간다. 마우스를 올려 두는 동안에는 시간이 멈춘다
'use strict';
const q = new URLSearchParams(location.search);
const toast = document.getElementById('toast');
const stay = Number(q.get('ms') ?? 10000); // 0 = 직접 닫을 때까지
const slide = Number(q.get('slide')) || 300;
document.getElementById('title').textContent = q.get('title') || '';
document.getElementById('body').textContent = q.get('body') || '';
toast.style.setProperty('--slide', `${slide}ms`);

let left = stay, startedAt = 0, timer = null, leaving = null, hover = false;
function run() {
  if (!stay || hover) return;
  clearTimeout(timer);
  startedAt = Date.now();
  timer = setTimeout(() => { toast.classList.add('out'); leaving = setTimeout(() => window.api.toastClose(), slide + 100); }, left);
}
toast.onmouseenter = () => {
  hover = true;
  if (!stay) return;
  clearTimeout(timer); clearTimeout(leaving);
  toast.classList.remove('out'); // 내려가던 중이면 다시 올라온다
  if (startedAt) left = Math.max(3000, left - (Date.now() - startedAt)); // 마우스를 뗀 뒤에도 최소 3초는 더 보인다
};
toast.onmouseleave = () => { hover = false; run(); };
toast.onclick = () => window.api.toastClick();
document.getElementById('close').onclick = (e) => { e.stopPropagation(); window.api.toastClose(); };
requestAnimationFrame(() => requestAnimationFrame(() => { toast.classList.add('in'); setTimeout(run, slide); }));
