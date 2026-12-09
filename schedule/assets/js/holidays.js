/* Schedule Studio — 日本の祝日と会社の休日。
   日本の祝日は「国民の祝日に関する法律」に沿って画面側で計算する（API には持たない）。
   **法律が変わったら（祝日の追加・移動）、この jpHolidays を直す。** 照合用: 内閣府「国民の祝日」の一覧。
   会社の休日（休業日 off／出勤日 work）は API の bootstrap で受け取る（SS.D.holidays）。会社の登録が祝日より優先する。
   設計書: Schedule Studio/docs/design.md §3-2 */
(function (SS) {
  const { pad } = SS;
  const key = (y, m, d) => y + '-' + pad(m) + '-' + pad(d);
  /* その月の n 回目の月曜日 */
  const nthMonday = (y, m, n) => { const w = new Date(y, m - 1, 1).getDay(); return 1 + ((8 - w) % 7) + (n - 1) * 7; };
  /* 春分・秋分の日（1980〜2099 年に使える計算式） */
  const equinox = (y, base) => Math.floor(base + 0.242194 * (y - 1980) - Math.floor((y - 1980) / 4));

  const memo = {};
  /* その年の祝日 { 'YYYY-MM-DD': '名前' } */
  SS.jpHolidays = function (y) {
    if (memo[y]) return memo[y];
    const h = {};
    const add = (m, d, n) => { h[key(y, m, d)] = n; };
    if (y < 1980 || y > 2099) return (memo[y] = h);   // 計算式が使える範囲だけ
    add(1, 1, '元日');
    add(1, nthMonday(y, 1, 2), '成人の日');
    add(2, 11, '建国記念の日');
    if (y >= 2020) add(2, 23, '天皇誕生日');
    add(3, equinox(y, 20.8431), '春分の日');
    add(4, 29, '昭和の日');
    add(5, 3, '憲法記念日');
    add(5, 4, 'みどりの日');
    add(5, 5, 'こどもの日');
    /* 2020・2021 年は東京オリンピックで海の日・スポーツの日・山の日が移った */
    if (y === 2020) { add(7, 23, '海の日'); add(7, 24, 'スポーツの日'); add(8, 10, '山の日'); }
    else if (y === 2021) { add(7, 22, '海の日'); add(7, 23, 'スポーツの日'); add(8, 8, '山の日'); }
    else {
      add(7, nthMonday(y, 7, 3), '海の日');
      if (y >= 2016) add(8, 11, '山の日');
      add(10, nthMonday(y, 10, 2), y >= 2020 ? 'スポーツの日' : '体育の日');
    }
    add(9, nthMonday(y, 9, 3), '敬老の日');
    add(9, equinox(y, 23.2488), '秋分の日');
    add(11, 3, '文化の日');
    add(11, 23, '勤労感謝の日');
    if (y < 2019) add(12, 23, '天皇誕生日');

    /* 国民の休日: 祝日にはさまれた平日（例: 敬老の日と秋分の日のあいだ） */
    Object.keys(h).forEach(k => {
      const mid = SS.addD(k, 1), next = SS.addD(k, 2);
      if (h[next] && !h[mid] && SS.parse(mid).getDay() !== 0) h[mid] = '国民の休日';
    });
    /* 振替休日: 祝日が日曜日なら、その後の最初の祝日でない日 */
    Object.keys(h).sort().forEach(k => {
      if (SS.parse(k).getDay() !== 0) return;
      let d = SS.addD(k, 1);
      while (h[d]) d = SS.addD(d, 1);
      if (d.slice(0, 4) === String(y)) h[d] = '振替休日';
    });
    return (memo[y] = h);
  };

  /* 会社の休日を日付で引けるようにする（D.holidays を差し替えたら呼ぶ） */
  let co = {};
  SS.indexHolidays = () => { co = {}; (SS.D.holidays || []).forEach(x => { co[x.date] = x; }); };

  /* その日の扱い。null = ふつうの日
     { name: 表示する名前, off: 休み（赤くする）, work: 会社の出勤日, company: 会社の登録か, jp: 祝日の名前 } */
  SS.dayInfo = function (d) {
    const jp = SS.jpHolidays(+d.slice(0, 4))[d] || '', c = co[d];
    if (c) return { name: c.name, off: c.kind === 'off', work: c.kind === 'work', company: true, jp };
    if (jp) return { name: jp, off: true, work: false, company: false, jp };
    return null;
  };
  /* 日付の枠に付ける class（hol = 赤い数字、cwork = 出勤日で土日・祝日の色を消す、coff = 会社の休業日の薄い背景） */
  SS.dayCls = function (d) {
    const i = SS.dayInfo(d);
    if (!i) return '';
    return i.work ? 'cwork' : 'hol' + (i.company ? ' coff' : '');
  };
})(window.SS);
