// Pure GPUI-free owner of Resume Entry countdown and target wall-clock time formatting.
// Units, "Due now", and month names come from the locale catalog (English by default).

import { createTranslator } from "./i18n.js";

const EN = createTranslator("en");

function pad2(n) {
  return String(Math.max(0, Math.floor(n))).padStart(2, "0");
}

export function parseResumeTimestamp(raw) {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw !== "string" || !raw.trim()) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

export function formatCountdown(resumeAt, nowMs, tr = EN) {
  const targetMs = parseResumeTimestamp(resumeAt);
  if (targetMs === null) return "—";
  const now = typeof nowMs === "number" && Number.isFinite(nowMs) ? nowMs : Date.now();
  const remainingSec = Math.ceil((targetMs - now) / 1000);
  if (remainingSec <= 0) return tr("countdown.dueNow");

  const days = Math.floor(remainingSec / 86_400);
  const hours = Math.floor((remainingSec % 86_400) / 3_600);
  const minutes = Math.floor((remainingSec % 3_600) / 60);
  const seconds = remainingSec % 60;

  if (days >= 1) {
    if (hours > 0) return tr("countdown.daysHours", { days, hours });
    if (minutes > 0) return tr("countdown.daysMinutes", { days, minutes });
    return tr("countdown.days", { days });
  }
  if (hours >= 1) {
    return tr("countdown.hoursMinutes", { hours, minutes: pad2(minutes) });
  }
  if (minutes >= 1) {
    return tr("countdown.minutesSeconds", { minutes, seconds: pad2(seconds) });
  }
  return tr("countdown.seconds", { seconds });
}

export function formatTargetTime(resumeAt, nowMs, { utc = false, tr = EN } = {}) {
  const targetMs = parseResumeTimestamp(resumeAt);
  if (targetMs === null) return "";
  const now = typeof nowMs === "number" && Number.isFinite(nowMs) ? nowMs : Date.now();

  const target = new Date(targetMs);
  const ref = new Date(now);

  const tYear = utc ? target.getUTCFullYear() : target.getFullYear();
  const tMonth = utc ? target.getUTCMonth() : target.getMonth();
  const tDay = utc ? target.getUTCDate() : target.getDate();
  const tHour = utc ? target.getUTCHours() : target.getHours();
  const tMin = utc ? target.getUTCMinutes() : target.getMinutes();

  const rYear = utc ? ref.getUTCFullYear() : ref.getFullYear();
  const rMonth = utc ? ref.getUTCMonth() : ref.getMonth();
  const rDay = utc ? ref.getUTCDate() : ref.getDate();

  const clock = `${pad2(tHour)}:${pad2(tMin)}`;
  if (tYear === rYear && tMonth === rMonth && tDay === rDay) {
    return clock;
  }
  return tr("date.monthDayTime", {
    month: tr(`date.month.${tMonth + 1}`),
    day: tDay,
    time: clock,
  });
}
