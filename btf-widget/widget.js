const P = (l, d) => ({ light: l, dark: d });
const GROUND = P("#FF9A7E", "#33120C");
const WELL = P("#FB8769", "#4A1B12");
const INK = P("#240803", "#FFEDE6");
const GRAY = P("#240803B8", "#FFEDE6B3");
const ACCENT = P("#240803", "#FF9A7D");
const MUTED = P("#240803B8", "#FFEDE68A");
const FULL = { maxWidth: "infinity", maxHeight: "infinity" };
const LEFT = { maxWidth: "infinity", frameAlign: "leading" };

const system = ({ ground = P("#FFFFFF", "#1F1F1F"), well = P("#F4F4F4", "#2C2C2C"), ink = P("#1A1A1A", "#EFEFEF"), gray = P("#1A1A1AB3", "#EFEFEFB3"), accent = ink, muted = P("#1A1A1A9E", "#EFEFEF8C") } = {}) => {
  const t = (s, font, weight, o = {}) => Text(String(s), { font, weight, color: ink, lineLimit: 1, ...o });
  const pill = (label, color, { icon, font = 15, ...o }) => HStack({ spacing: 6, clip: "capsule", ...o }, icon ? Icon(icon, { font: 17, weight: "semibold", color }) : null, t(label, font, "semibold", { color, padding: { trailing: icon ? 4 : 0 } }));
  return { ground, well, ink, gray, accent, muted, t,
    second: (s, font = 15, o = {}) => t(s, font, "regular", { color: gray, ...o }),
    main: (label, action, args, o = {}) => Button({ action, args }, pill(label, ground, { height: 40, padding: { horizontal: 16 }, background: ink, ...o })),
    quiet: (label, action, args, o = {}) => Button({ action, args }, pill(label, ink, { height: 32, padding: { horizontal: 12 }, border: { color: { color: ink, opacity: 0.2 }, width: 1 }, ...o })),
    round: (icon, label, action, args, o = {}) => Button({ action, args }, Icon(icon, { label, font: 17, color: gray, width: 32, height: 32, ...o })),
    hero: (label, value, font = 34, o = {}) => VStack({ align: "leading", spacing: 2 }, t(label, 15, "regular", { color: gray }), t(value, font, "bold", { contentTransition: "numericText", accentable: true, ...o })),
    root: { containerBackground: { linear: [ground, ground] }, tint: accent, color: ink, lineGap: 3, padding: 4, ...FULL } };
};

const S = system({ ground: GROUND, well: WELL, ink: INK, gray: GRAY, accent: ACCENT, muted: MUTED });

const DAY = 86400000;
const dayKey = (ms, tz) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(ms));
const midnights = (now, n = 3) => Array.from({ length: n }, (_, i) => {
  const d = new Date(now);
  return { at: new Date(d.getFullYear(), d.getMonth(), d.getDate() + i + 1).getTime() + 1000, state: {} };
});

function regime(score) {
  if (score >= 7) return { label: "BUY", icon: "lightning" };
  if (score >= 4) return { label: "WATCH", icon: "eye" };
  return { label: "WAIT", icon: "clock" };
}

const pulse = (ctx, score) => Rectangle({ fill: WELL, ...FULL, height: ctx.height * Math.min(score, 10) / 10, frameAlign: "bottom" });

const segments = (score) => HStack({ spacing: 2, ...LEFT, height: 8 },
  ...Array.from({ length: 10 }, (_, i) =>
    Capsule({ fill: i < score ? INK : { color: INK, opacity: 0.15 }, maxWidth: "infinity", height: 8 })));

const badge = (r) => HStack({ spacing: 6 },
  Icon(r.icon, { font: 17, weight: "semibold", color: INK }),
  S.t(r.label, 15, "semibold"));

const addIcon = (s, h) => Button({ action: "up", hidden: s >= 10 },
  Icon("plus", { label: "Increase", font: 17, weight: "semibold", color: GROUND, width: h, height: h, background: INK, clip: "circle" }));

const addFull = (s) => Button({ action: "up", hidden: s >= 10 },
  HStack({ spacing: 6, maxWidth: "infinity", height: 40, padding: { horizontal: 16 }, background: INK, clip: "capsule" },
    Icon("plus", { font: 17, weight: "semibold", color: GROUND }),
    S.t("Add", 15, "semibold", { color: GROUND, padding: { trailing: 4 } })));

const subBtn = (s) => Button({ action: "down", hidden: s <= 0 },
  Icon("minus", { label: "Decrease", font: 17, color: INK, width: 32, height: 32, border: { color: { color: INK, opacity: 0.4 }, width: 1 }, clip: "circle" }));

function weekBars(ctx, s, h) {
  const dow = new Date(ctx.now).getDay();
  const names = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  return HStack({ spacing: 0, ...LEFT },
    ...["S", "M", "T", "W", "T", "F", "S"].map((label, i) => {
      const val = i === dow ? s : (ctx.state.log[dayKey(ctx.now - (dow - i) * DAY, ctx.timeZone)] ?? 0);
      const share = Math.min(val, 10) / 10;
      const isToday = i === dow;
      return [i ? Spacer({ minLength: 0 }) : null,
        VStack({ spacing: 4, width: 30 },
          ZStack({ align: "bottom", width: 14, height: h, clip: "capsule" },
            Rectangle({ fill: { color: INK, opacity: 0.15 } }),
            Rectangle({ fill: val > 0 || isToday ? INK : { color: INK, opacity: 0.25 }, height: Math.max(14, h * share) })),
          S.t(label, 13, isToday ? "semibold" : "regular", {
            label: names[i] + ", score " + val,
            color: isToday ? INK : GRAY }))];
    }));
}

function guideBlock() {
  const rows = [
    { range: "7–10", label: "BUY", desc: "High fear, deploy", icon: "lightning" },
    { range: "4–6", label: "WATCH", desc: "Moderate, monitor", icon: "eye" },
    { range: "0–3", label: "WAIT", desc: "Low fear, hold", icon: "clock" },
  ];
  return Grid({ vSpacing: 8, hSpacing: 8, ...LEFT },
    ...rows.map(r => GridRow({},
      S.t(r.range, 13, "bold", { monospacedDigit: true, frameAlign: "leading" }),
      Icon(r.icon, { font: 17, color: INK }),
      S.t(r.label, 13, "semibold", { frameAlign: "leading" }),
      S.t(r.desc, 13, "regular", { color: GRAY, frameAlign: "leading" }))));
}

widget = {
  layout: 2,
  initialState: { score: 0, updatedAt: null, log: {} },
  refreshMinutes: 720,
  timeline(ctx) { return midnights(ctx.now); },
  actions: {
    up(ctx) {
      if (ctx.state.score < 10) {
        ctx.state.score += 1;
        ctx.state.updatedAt = ctx.now;
        ctx.state.log[dayKey(ctx.now, ctx.timeZone)] = ctx.state.score;
      }
    },
    down(ctx) {
      if (ctx.state.score > 0) {
        ctx.state.score -= 1;
        ctx.state.updatedAt = ctx.now;
        ctx.state.log[dayKey(ctx.now, ctx.timeZone)] = ctx.state.score;
      }
    },
  },
  render(ctx) {
    const s = ctx.state.score, r = regime(s), f = ctx.family;
    const ago = ctx.state.updatedAt
      ? Text({ date: ctx.state.updatedAt, style: "relative", font: 13, color: MUTED, lineLimit: 1, fixedSize: true })
      : S.second("Not set", 13);

    if (f === "small") {
      return ZStack({ ...S.root, fullBleed: true, padding: 0 },
        pulse(ctx, s),
        VStack({ align: "leading", spacing: 0, padding: 20, ...FULL },
          S.t("BTF", 15, "regular", { color: GRAY }),
          S.t(String(s), 34, "bold", { contentTransition: "numericText", accentable: true }),
          Spacer({ minLength: 4 }),
          badge(r),
          Spacer({ minLength: 0 }),
          HStack({ spacing: 8, margin: { horizontal: -4, bottom: -4 } },
            subBtn(s), addIcon(s, 36))));
    }

    if (f === "medium") {
      return ZStack({ ...S.root, fullBleed: true, padding: 0 },
        pulse(ctx, s),
        VStack({ align: "leading", spacing: 0, padding: 20, ...FULL },
          HStack({ align: "top", spacing: 0, ...FULL },
            VStack({ align: "leading" },
              S.t("BTF Score", 15, "regular", { color: GRAY }),
              S.t(String(s), 34, "bold", { contentTransition: "numericText", accentable: true })),
            Spacer(),
            HStack({ spacing: 8, width: 80, frameAlign: "trailing", margin: { trailing: -4 } },
              subBtn(s), addIcon(s, 36))),
          Spacer({ minLength: 6 }),
          HStack({ spacing: 8 }, badge(r), Spacer({ minLength: 0 }), ago),
          Spacer({ minLength: 6 }),
          Progress({ value: s, total: 10, style: "linear", tint: INK })));
    }

    const head = S.hero("BTF Score", String(s), 34, LEFT);
    const btns = HStack({ spacing: 8, margin: { horizontal: -4, bottom: -4 } }, subBtn(s), addFull(s));

    if (f === "large") {
      return ZStack({ ...S.root, fullBleed: true, padding: 0 },
        pulse(ctx, s),
        VStack({ align: "leading", spacing: 0, padding: 20, ...FULL },
          head,
          Spacer({ minLength: 8 }),
          HStack({ spacing: 8 }, badge(r), Spacer({ minLength: 0 }), ago),
          Spacer({ minLength: 12 }),
          segments(s),
          Spacer({ minLength: 16 }),
          S.t("This week", 17, "semibold", LEFT),
          Spacer({ minLength: 8 }),
          weekBars(ctx, s, 80),
          Spacer({ minLength: 0 }),
          btns));
    }

    return ZStack({ ...S.root, fullBleed: true, padding: 0 },
      pulse(ctx, s),
      VStack({ align: "leading", spacing: 0, padding: 20, ...FULL },
        head,
        Spacer({ minLength: 8 }),
        HStack({ spacing: 8 }, badge(r), Spacer({ minLength: 0 }), ago),
        Spacer({ minLength: 12 }),
        segments(s),
        Spacer({ minLength: 16 }),
        S.t("This week", 17, "semibold", LEFT),
        Spacer({ minLength: 8 }),
        weekBars(ctx, s, 100),
        Spacer({ minLength: 16 }),
        S.t("Score guide", 17, "semibold", LEFT),
        Spacer({ minLength: 8 }),
        guideBlock(),
        Spacer({ minLength: 0 }),
        btns));
  }
};
