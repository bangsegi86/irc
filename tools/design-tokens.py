#!/usr/bin/env python3
# 사랑방 색 묶음과 글자/바탕 대비 확인 (ui-ux-pro-max 기준: 4.5:1 이상). 실행: python3 tools/design-tokens.py
# 색을 바꿀 때는 여기 값을 먼저 고쳐 대비를 확인한 뒤 client/renderer/style.css, server/gui/gui.css 의 변수 묶음에 옮긴다.
# 사랑방 색 묶음(어두운/밝은)과 대비 계산
DARK = dict(
  rail='#0B1120', side='#111827', chat='#0F172A', raised='#1E293B', line='#263247', line_strong='#3A4A63',
  text='#F1F5F9', dim='#A3AFC2', hover='#172033', active='#1F2B44',
  accent='#2563EB', accent_text='#7CB4FF', on_accent='#FFFFFF', accent_soft='#172A4D',
  bad='#FF8A80', badge='#DC2626', on='#22C55E', off='#64748B', warn_bg='#4A3A12', warn_tx='#FDE9A8',
  called='#2A2414', flash='#3B3214', mention_bg='#3F3313', mention_tx='#FCD77A',
  code_bg='#0B1120', kw='#7CB4FF', str='#F2B482', num='#A3D977', com='#8C98AB', key='#93C5FD',
  hl_yellow='#6B5513', hl_yellow_tx='#FFF3C4', hl_green='#1E5A3E', hl_green_tx='#D7F7E6',
  hl_pink='#6E2A4C', hl_pink_tx='#FFE0EE', hl_blue='#1E3F73', hl_blue_tx='#DBEAFE',
)
LIGHT = dict(
  rail='#E2E8F0', side='#F8FAFC', chat='#FFFFFF', raised='#F1F5F9', line='#E2E8F0', line_strong='#CBD5E1',
  text='#0F172A', dim='#475569', hover='#F1F5F9', active='#E2E8F0',
  accent='#2563EB', accent_text='#1D4ED8', on_accent='#FFFFFF', accent_soft='#DBEAFE',
  bad='#B91C1C', badge='#DC2626', on='#059669', off='#94A3B8', warn_bg='#FEF3C7', warn_tx='#713F12',
  called='#FFF8E1', flash='#FDECB5', mention_bg='#FEF0C7', mention_tx='#7A4A00',
  code_bg='#F8FAFC', kw='#1D4ED8', str='#9A3412', num='#3F6212', com='#64748B', key='#0E6A8A',
  hl_yellow='#FDE68A', hl_yellow_tx='#422006', hl_green='#BBF7D0', hl_green_tx='#14532D',
  hl_pink='#FBCFE8', hl_pink_tx='#500724', hl_blue='#BFDBFE', hl_blue_tx='#172554',
)
def lum(h):
    h = h.lstrip('#'); c = [int(h[i:i+2], 16) / 255 for i in (0, 2, 4)]
    c = [x / 12.92 if x <= 0.03928 else ((x + 0.055) / 1.055) ** 2.4 for x in c]
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
def ratio(a, b):
    la, lb = sorted([lum(a), lum(b)], reverse=True); return (la + 0.05) / (lb + 0.05)
PAIRS = [('text','chat'),('text','side'),('text','raised'),('dim','chat'),('dim','side'),('dim','raised'),('dim','hover'),('accent_text','chat'),('accent_text','side'),
  ('on_accent','accent'),('bad','chat'),('warn_tx','warn_bg'),('mention_tx','mention_bg'),('text','called'),('text','active'),('text','accent_soft'),
  ('kw','code_bg'),('str','code_bg'),('num','code_bg'),('com','code_bg'),('key','code_bg'),('text','code_bg'),
  ('hl_yellow_tx','hl_yellow'),('hl_green_tx','hl_green'),('hl_pink_tx','hl_pink'),('hl_blue_tx','hl_blue')]
if __name__ == '__main__':
    bad = 0
    for name, t in (('어두운', DARK), ('밝은', LIGHT)):
        for a, b in PAIRS:
            r = ratio(t[a], t[b]); ok = r >= 4.5
            bad += not ok
            if not ok: print(f'{name} {a} on {b}: {r:.2f}  ← 부족')
        print(name, '최저', min(f"{ratio(t[a], t[b]):.2f} {a}/{b}" for a, b in PAIRS), '| 흰 글자/뱃지', f"{ratio('#FFFFFF', t['badge']):.2f}", '| 접속점/바탕(3:1 기준)', f"{ratio(t['on'], t['side']):.2f}")
    # 0.15 사람마다 이름 색: 대화 바탕·마우스 올림·호출 바탕 위에서
    NAMES = {'어두운': (['#F9A8D4', '#FCA5A5', '#FDBA74', '#FCD34D', '#86EFAC', '#5EEAD4', '#67E8F9', '#C4B5FD'], DARK),
             '밝은': (['#BE185D', '#B91C1C', '#C2410C', '#92400E', '#166534', '#0F766E', '#0E7490', '#6D28D9'], LIGHT)}
    for name, (cols, t) in NAMES.items():
        worst = min(ratio(c, t[b]) for c in cols for b in ('chat', 'hover', 'called'))
        bad += worst < 4.5
        print(name, '이름 색 최저', f'{worst:.2f}')
    print('부족', bad)
