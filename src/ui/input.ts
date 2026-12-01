import { terrDef, terrMain } from '../rules/terrain';
import { TERRAIN_HINT as terrHint } from '../data/terrain';
import { A } from '../data/actions';
import { LIGHT_RU } from '../data/labels';
import {
  canControl,
  canTarget,
  perform,
  performMove,
  screenFor,
  validCell,
  validThrow,
  validTrap,
} from '../rules/actions';
import { barsAt, bfs, doorAt, footFree, inFoot, los, pairOptions, pathTo, unitAt } from '../rules/geometry';
import { ev, uName } from '../rules/log';
import { hiddenFrom, unitLight } from '../rules/light';
import { validFlash } from '../rules/magic';
import { koAt } from '../rules/pain';
import { hAt, hasHeights, isStairs, pathSteps } from '../rules/height';
import { adLeft, canActiveDefend, resist } from '../rules/reactions';
import { activeMods, hitCalc, speedOf } from '../rules/stats';
import { openWounds } from '../rules/wounds';
import { SET } from '../settings';
import { GEN, S, SIMULATING, alive, selUnit } from '../state';
import { onEndTurn } from '../rules/turns';
import { isHuman } from '../rules/actions';
import { askChoice } from './prompt';
import { renderHL } from './board';
import { closeCtx, openCtx } from './ctxmenu';
import { editorClick } from './editor';
import { FC_KINDS, actState, effAct, render, zocPreview } from './panels';
import { remember } from './history';
import { armorTxt, hpTxt } from './status';
import { $, CANCEL, cheb, esc, fmtN, key, pct, sgn, sum } from '../util';
/* Чем нажали последний раз: пальцем — удар по цели сначала показывает карточку прогноза. */
export let lastPtr = 'mouse';
export function notePointer(e) {
  lastPtr = e.pointerType || 'mouse';
}
/* Завершить ход: если у кого-то из героев остались ОД и есть кого атаковать — один раз спросить. */
export async function endTurnUI() {
  if (!S || S.busy || S.over || S.editor || !isHuman(S.phase)) return;
  const mark = S.round + ':' + S.phaseIdx;
  if (S.warned !== mark) {
    const idle = alive(S.phase).filter(
      u =>
        u.od > 0 &&
        !u.skipped &&
        u.acts.some(id => A[id] && ['attack', 'pair'].includes(A[id].kind) && actState(u, id).ok),
    );
    if (idle.length) {
      S.warned = mark;
      const go = await askChoice(
        'Завершить ход?',
        `<p>${idle.map(u => `<b>${esc(u.name)}</b> — ${u.od} ОД`).join(', ')}: ${idle.length > 1 ? 'есть' : 'есть'} кого атаковать. Неистраченные ОД уйдут на защиту до следующего хода.</p>`,
        [
          { label: 'Завершить ход', v: true, sub: 'Enter' },
          { label: 'Вернуться к ходу', v: false, sub: 'Esc' },
        ],
      );
      if (!go) return;
    }
  }
  remember();
  await onEndTurn();
}
export const CELL_KINDS = ['door', 'objectStrike', 'objectPush'];
export const IMMEDIATE = [
  'self',
  'circle',
  'prisonCircle',
  'prisonRelease',
  'charge',
  'escape',
  'aura',
  'breakbind',
  'unbind',
  'standup',
  'prep',
  'unlasso',
  'ragnaCut',
  'lazarMortify',
  'pickup',
];
export function onAction(id) {
  const u = selUnit();
  if (!canControl(u)) return;
  const a = A[id],
    st = actState(u, id);
  if (!st.ok) return;
  if (IMMEDIATE.includes(a.kind)) {
    run(() => perform(u, id));
    return;
  }
  S.act = S.act === id ? null : id;
  S.pendT = null;
  S.pathNote = null;
  hideTip();
  render();
}
export async function run(fn) {
  remember();
  closeCtx();
  S.busy = true;
  S.act = null;
  S.pendT = null;
  S.pathNote = null;
  hideTip();
  render();
  const g = GEN;
  try {
    await fn();
  } catch (e) {
    if (e !== CANCEL) console.error(e);
  }
  if (g === GEN) {
    S.busy = false;
    render();
  }
}
export function cellFromEvent(e) {
  const c = e.target.closest && e.target.closest('.c');
  if (!c) return null;
  return {
    x: +c.getAttribute('data-x'),
    y: +c.getAttribute('data-y'),
  };
}
export function onCellClick(e) {
  if (SIMULATING) return;
  const p = cellFromEvent(e);
  if (!p) return;
  if (S.editor) {
    editorClick(p.x, p.y);
    return;
  }
  /* ведущий переставляет бойца */
  if (S.gmMove != null && !S.busy) {
    const m = S.units.find(o => o.id === S.gmMove);
    S.gmMove = null;
    if (m && footFree(m, p.x, p.y)) {
      remember();
      m.x = p.x;
      m.y = p.y;
      ev(`🎲 Ведущий переставил ${uName(m)}`);
    }
    render();
    return;
  }
  if (S.busy) return;
  const u = selUnit(),
    t = unitAt(p.x, p.y) || koAt(p.x, p.y),
    cur = effAct(u);
  if (cur && canControl(u)) {
    const a = A[cur],
      id = cur;
    if (a.kind === 'move') {
      const dist = bfs(u, {
        max: a.stepback ? 1 : speedOf(u) * Math.min(2, u.od),
      });
      const v = dist.get(key(p.x, p.y));
      if (v && v.d > 0) {
        /* пальцем: первое касание показывает путь и цену, второе — идёт */
        if (lastPtr === 'touch' && (!S.hover || S.hover.x !== p.x || S.hover.y !== p.y)) {
          S.hover = p;
          S.pathNote = `путь ${v.d} кл. · ${v.d <= speedOf(u) ? 1 : 2} ОД — нажмите ещё раз, чтобы пойти`;
          render();
          return;
        }
        run(() => performMove(u, p.x, p.y, id));
        return;
      }
    } else if (a.kind === 'pair') {
      if (t && pairOptions(u).some(q => q.includes(t))) {
        run(() => perform(u, id, t));
        return;
      }
    } else if (a.kind === 'wswap') {
      run(() => perform(u, id));
      return;
    } else if (a.kind === 'throw') {
      if (validThrow(u, a, p)) {
        run(() => perform(u, id, p));
        return;
      }
    } else if (a.kind === 'trap') {
      if (validTrap(u, p)) {
        run(() => perform(u, id, p));
        return;
      }
    } else if (a.kind === 'flash') {
      if (validFlash(u, p)) {
        run(() => perform(u, id, p));
        return;
      }
    } else if (CELL_KINDS.includes(a.kind)) {
      if (validCell(u, a, p.x, p.y)) {
        run(() => perform(u, id, p));
        return;
      }
    } else if (t && canTarget(u, a, t)) {
      if (lastPtr === 'touch' && FC_KINDS.includes(a.kind) && S.pendT !== t.id) {
        S.pendT = t.id;
        renderHL();
        return;
      }
      run(() => perform(u, id, t));
      return;
    }
  }
  if (S.act) {
    S.act = null;
    S.pendT = null;
    closeCtx();
    render();
    return;
  }
  openCtx(e, p, t || S.units.find(o => inFoot(o, p.x, p.y)));
}
export function onCellHover(e) {
  const p = cellFromEvent(e);
  if (!p) {
    S.hover = null;
    hideTip();
    return;
  }
  if (!S.hover || S.hover.x !== p.x || S.hover.y !== p.y) {
    S.hover = p;
    renderHL();
  }
  showTip(e, p);
}
/* Карточка клетки с высотой: уровень и что он значит по правилам. */
export function heightTip(lv: number, st: boolean) {
  if (st)
    return `<b>Лестница</b>${lv ? ' · уровень ' + lv : ''}<div class="m">Подъём и спуск на соседний уровень — без доплаты ОД.</div>`;
  if (lv > 0)
    return `<b>Уровень ${lv}</b><div class="m">Сверху атаки +2. Пунктир по краю — подъём на 1 уровень за лишнее ОД, толстая кромка — 2 уровня и больше, пешком не пройти. Спуск на 1 — без доплаты; столкнутый с края получает Боль по высоте, с 3 уровней — рану.</div>`;
  return `<b>Яма, уровень ${lv}</b><div class="m">Отсюда виден только край. Выбраться на 1 уровень — лишнее ОД, перепад в 2 и больше пешком не пройти.</div>`;
}
/* Что за клетка: предмет, высота, лестница, дверь, решётка. Пустая строка — нечего показать. */
export function cellTipHTML(p) {
  const d = doorAt(p.x, p.y),
    b = barsAt(p.x, p.y),
    hv = hAt(p.x, p.y),
    st = isStairs(p.x, p.y),
    td = terrDef(p.x, p.y),
    to = terrMain(p.x, p.y).t;
  if (td && (!td.collapse || S.editor))
    return `<b>${esc(td.name)}</b>${td.hp != null ? ` · прочность ${to.hp}/${td.hp}` : ''}${hv ? ' · высота ' + hv : ''}<div class="m">${terrHint(td)}</div>`;
  if (hv || st) return heightTip(hv, st);
  if (!S.editor && (d || b))
    return d
      ? `Дверь: ${d.open ? 'открыта' : 'закрыта'}${d.locked ? ', заперта' : ''}`
      : `Решётка: свет проходит, пройти нельзя, ${b.shoot ? 'бить сквозь неё можно' : 'бить сквозь неё нельзя'}`;
  return '';
}
/* Телефон: долгое нажатие на клетку — её карточка на несколько секунд. */
let cellTipT = 0;
export function showCellTip(x: number, y: number, cx: number, cy: number) {
  const tip = $('#tip');
  tip.innerHTML = cellTipHTML({ x, y }) || `Пол${hasHeights() ? ' · уровень 0' : ''}`;
  tip.hidden = false;
  const r = tip.getBoundingClientRect();
  tip.style.left = Math.max(8, Math.min(innerWidth - r.width - 8, cx - r.width / 2)) + 'px';
  tip.style.top = Math.max(8, cy - r.height - 24) + 'px';
  clearTimeout(cellTipT);
  cellTipT = window.setTimeout(hideTip, 4000);
}
export function hideTip() {
  $('#tip').hidden = true;
}
export function showTip(e, p) {
  const tip = $('#tip'),
    u = selUnit();
  const cur = effAct(u);
  if (S.editor || S.busy || !u || !cur || !canControl(u) || (!S.act && unitAt(p.x, p.y))) {
    const o = unitAt(p.x, p.y);
    if (o && !S.editor) {
      tip.innerHTML = `<b>${esc(o.name)}</b> · ${hpTxt(o)}${hAt(o.x, o.y) ? ' · высота ' + hAt(o.x, o.y) : ''}<div class="m">${`стойкость ${resist(o)}`} · броня ${armorTxt(o)} · ОД ${o.od}${o.side !== S.phase ? ' (запас реакций)' : ''} · акт. защита ${adLeft(o) > 0 ? 'есть' : 'нет'} · ${LIGHT_RU[unitLight(o)]}${o.nv ? ', ночное зрение' : ''}</div>`;
    } else {
      const html = cellTipHTML(p);
      if (!html) {
        hideTip();
        return;
      }
      tip.innerHTML = html;
    }
  } else {
    const a = A[cur];
    let html = '';
    if (FC_KINDS.includes(a.kind) && $('#fcard') && !$('#fcard').hidden) {
      hideTip();
      return;
    }
    if (a.kind === 'move') {
      const sp = speedOf(u),
        dist = bfs(u, {
          max: a.stepback ? 1 : sp * Math.min(2, u.od),
        }),
        v = dist.get(key(p.x, p.y));
      if (!v || !v.d) {
        hideTip();
        return;
      }
      const path = pathTo(dist, p.x, p.y);
      const zp = a.stepback ? [] : zocPreview(u, path);
      const hv = hAt(p.x, p.y),
        hs = hasHeights() ? pathSteps(u, path) : { up: [], down: [] };
      /* цена пути по шагам: подъёмы без лестницы (каждый — как лишнее ОД), спуски-прыжки, выходы из зоны контроля */
      const steps = [
        hs.up.length ? `<div class="m">Подъём на уровень без лестницы: ${hs.up.length} — каждый стоит ещё ${sp} клетки, как лишнее ОД</div>` : '',
        hs.down.length ? `<div class="m">Спуск на уровень: ${hs.down.length} — прыжок без доплаты</div>` : '',
      ].join('');
      html = `${a.stepback ? 'Отскок' : 'Путь'} ${v.d} гекс. · <b>${a.stepback || v.d <= sp ? 1 : 2} ОД</b>${hv ? ' · высота ' + hv : ''}${steps}${zp.map(z => `<div class="zw">Выход из зоны: ${esc(z.e.name)} ударит (${esc(A[z.id].name)}), попадёт в ${pct(z.p)}</div>`).join('')}`;
    } else if (a.kind === 'trap') {
      if (!validTrap(u, p)) {
        hideTip();
        return;
      }
      html = `Поставить капкан · 1 ОД<div class="m">осталось ${u.traps}</div>`;
    } else if (a.kind === 'throw') {
      if (!validThrow(u, a, p)) {
        hideTip();
        return;
      }
      html = `Бросить факел сюда · 1 ОД<div class="m">свет на ${SET.torchR || 3} гекса отсюда; в запасе ${u.torches}</div>`;
    } else if (CELL_KINDS.includes(a.kind)) {
      if (!validCell(u, a, p.x, p.y)) {
        hideTip();
        return;
      }
      const d = doorAt(p.x, p.y),
        td = terrDef(p.x, p.y),
        to = terrMain(p.x, p.y).t;
      html =
        a.kind === 'door'
            ? `${d.open ? 'Закрыть' : 'Открыть'} дверь · 1 ОД`
            : a.kind === 'objectStrike'
              ? `Ударить: ${esc(td.name)} · 1 ОД<div class="m">d20 + атака против 10; прочность ${to.hp}/${td.hp}</div>`
              : `Толкнуть: ${esc(td.name)} · 1 ОД<div class="m">${td.hp === 8 ? 'd20 + Сила против 15' : 'катится всегда'}; столкновение — Неустойчивость</div>`;
    } else {
      const t = unitAt(p.x, p.y);
      if (!t || !canTarget(u, a, t)) {
        if (t && t.side !== u.side && !['swap', 'bandage'].includes(a.kind)) {
          const l = los(u, t, u);
          html = `<span class="dim">${esc(t.name)} недоступен${hiddenFrom(u, t) ? ': стоит в темноте, только вплотную' : !l.ok ? ': линию перекрывает ' + esc(l.why) : cheb(u, t) < 2 && a.noAdj ? ': вплотную нельзя' : ''}</span>`;
        } else {
          hideTip();
          return;
        }
      } else if (a.kind === 'attack') {
        const h = hitCalc(u, a, t);
        html = `<b>${esc(u.name)} → ${esc(t.name)}</b> · ${esc(a.name)}<div class="big">${pct(h.hit)}</div>`;
        html += `<div class="m">d20 ${sgn(h.M)} против защиты ${h.D}</div>`;
        if (!los(u, t, u).ok) {
          const sc = screenFor(u, a, t);
          if (sc && sc.ally)
            html += `<div class="zw">Через ${esc(sc.ally.name)}: на d20 1–${2 * (sc.free + 1)} — попадание в него (${pct(0.1 * (sc.free + 1) - 0.05)} с учётом натуральной 1)</div>`;
        }
        html += `<div class="m">обычный ${pct(h.p[1])} · усиленный ${pct(h.p[2])} · крит ${pct(h.p[3])}</div><div class="m">${'Боль'} по степеням ${h.dm[1]} / ${h.dm[2]} / ${h.dm[3]}${''}</div><div>Ожидаемо <b>${fmtN(h.Eact)}</b> за действие${h.reps > 1 ? ` (${h.reps} броска)` : ''}</div>`;
        if (canActiveDefend(t))
          html += `<div class="dim">У цели есть активная защита: повторный бросок d20 ${sgn(sum(activeMods(t, a)))}</div>`;
      } else if (a.kind === 'swap') {
        html = `Поменяться местами с ${esc(t.name)} · 1 ОД`;
      } else if (a.kind === 'bandage') {
        const pts = a.pts || 3,
          ow = openWounds(t).length,
          cl = Math.min(pts, ow);
        html = `<b>Перевязка</b> → ${t === u ? 'себя' : esc(t.name)} · 1 бинт<div class="m">открытых ран ${ow}${t.bleed ? `, кровотечение (тяжесть ${t.bleed})` : ', не кровоточит'}</div><div class="m">3 пункта: закроет ран ${cl}${t.bleedX && cl < pts ? ', уймёт особое кровотечение' : ''}</div>`;
      } else {
        html = `<b>${esc(a.name)}</b> → ${t === u ? 'себя' : esc(t.name)} · ${a.cost} ОД${a.hint ? `<div class="m">${esc(a.hint)}</div>` : ''}`;
      }
    }
    tip.innerHTML = html;
  }
  tip.hidden = false;
  const r = tip.getBoundingClientRect();
  let x = e.clientX + 16,
    y = e.clientY + 14;
  if (x + r.width > innerWidth - 8) x = e.clientX - r.width - 14;
  if (y + r.height > innerHeight - 8) y = e.clientY - r.height - 12;
  tip.style.left = x + 'px';
  tip.style.top = y + 'px';
}
