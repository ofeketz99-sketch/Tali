// לאן מותר לחלון של Tali לנווט (13.0). לדף שנטען בחלון יש window.api (קריאה וכתיבה בכספת),
// ולכן רק דף הממשק עצמו מותר. עד 12.9 כל כתובת file: הותרה, וקובץ HTML מקומי קיבל את אותה גישה.
const { pathToFileURL } = require('url');

const bare = (url) => String(url).split(/[?#]/)[0];
const comparable = (url) => {
  const u = bare(url);
  try { return process.platform === 'win32' ? decodeURI(u).toLowerCase() : decodeURI(u); } catch { return u; }
};

function navigationDecision(url, appFile) {
  if (comparable(url) === comparable(pathToFileURL(appFile).href)) return 'app';
  return /^(https?|mailto):/i.test(String(url)) ? 'external' : 'block';
}

module.exports = { navigationDecision };
