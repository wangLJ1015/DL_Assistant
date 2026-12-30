// 注入 DLsite 作品頁的徽章樣式（§3.2.5）：單一常數，放進 closed shadow root 的 <style>。
// 不能含外部資源（check-manifest 會掃描）。order: 4 和 DLsite 的價格相同（購買按鈕是 5），徽章才會排在價格與按鈕之間。
// .frame 的高度固定：有沒有追蹤，外框大小都一樣。
export const BADGE_STYLE = `
:host { all: initial; display: block; width: 100%; order: 4; }
* { box-sizing: border-box; }
.frame {
  width: 100%; height: 104px; margin: 8px 0; padding: 7px 8px; overflow: hidden;
  border: 1px solid #c7d2fe; border-radius: 6px; background: #f8faff; color: #1f2937;
  font: 12px/1.45 system-ui, "Microsoft JhengHei", Meiryo, sans-serif; text-align: left;
}
.frame.open { height: auto; }
.row { display: flex; align-items: center; gap: 6px; }
.chip { padding: 0 5px; border-radius: 4px; background: #4f46e5; color: #fff; font-size: 11px; white-space: nowrap; }
.chip.paused { background: #6b7280; }
.price { font-size: 14px; font-weight: 700; white-space: nowrap; }
.sub { color: #4b5563; font-size: 11px; }
.credit { margin-top: 2px; color: #6b7280; font-size: 10px; }
.error { color: #b91c1c; }
.title { margin-top: 6px; font-weight: 700; }
button { font: inherit; cursor: pointer; }
button[aria-disabled="true"] { cursor: default; opacity: 0.6; }
.card { display: block; width: 100%; margin: 0; padding: 0; border: 0; background: none; color: inherit; text-align: left; }
.action {
  display: block; width: 100%; margin: 4px 0 0; padding: 5px 8px; border: 1px solid #4f46e5; border-radius: 4px;
  background: #fff; color: #4338ca; font-weight: 700; text-align: center;
}
.action.main { background: #4f46e5; color: #fff; }
.chart { display: block; width: 100%; height: 48px; margin-top: 6px; }
.line { fill: none; stroke: #7c3aed; stroke-width: 1.5; vector-effect: non-scaling-stroke; }
`;
