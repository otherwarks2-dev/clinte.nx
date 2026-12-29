const BOT_NAME = "RS. CHAT BOT V3";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function formatTime(date) {
  const hours = date.getHours();
  const minutes = date.getMinutes().toString().padStart(2, "0");
  const ampm = hours >= 12 ? "PM" : "AM";
  return `${hours % 12 || 12}:${minutes} ${ampm}`;
}

function stamp(date = new Date()) {
  return `${formatTime(date)} • ${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}

function card(icon, lines, footer = stamp()) {
  return [
    `╭─〔 ${icon} ${BOT_NAME} 〕`,
    ...lines.map(line => (line ? `│ ${line}` : "│")),
    `╰─〔 ⏱ ${footer} 〕`
  ].join("\n");
}

module.exports = { BOT_NAME, stamp, card };
