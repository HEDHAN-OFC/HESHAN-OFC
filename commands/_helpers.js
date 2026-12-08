exports.onOff = (v) => (v ? '✅ ON' : '❌ OFF');
exports.fmtTime = (s) => `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m ${Math.floor(s % 60)}s`;

