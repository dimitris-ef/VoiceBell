const $ = (s) => document.querySelector(s);

function render(s) {
  const pairing = Boolean(s.pairing);
  $('#step-token').hidden = s.hasToken && (s.paired || pairing);
  $('#step-pair').hidden = !pairing;
  $('#step-done').hidden = !s.paired || pairing;
  $('#settings').hidden = !s.paired;
  if (pairing) {
    $('#qr').src = s.pairing.qr;
    $('#code').textContent = s.pairing.code;
    $('#bot-link').textContent = `@${s.bot}`;
    $('#bot-link').onclick = () => tg.openLink(s.pairing.link);
  }
  if (s.paired) $('#paired-label').textContent = `Linked to ${s.chatName || 'your Telegram'}${s.bot ? ` via @${s.bot}` : ''}`;
  for (const r of document.querySelectorAll('input[name=when]')) r.checked = r.value === s.when;
  $('#voice-notes').checked = s.voiceNotes;
  $('#voice-notes').disabled = !s.ffmpeg;
  $('#ffmpeg-note').hidden = s.ffmpeg;
  if (document.activeElement !== $('#away-min')) $('#away-min').value = s.awayAfterMinutes;
  if (s.error) setMsg('#token-msg', s.error, 'err');
}

function setMsg(sel, text, kind) {
  const el = $(sel);
  el.textContent = text;
  el.className = `msg ${kind || ''}`;
}

$('#connect').onclick = async () => {
  const btn = $('#connect');
  btn.disabled = true;
  setMsg('#token-msg', 'Checking…');
  try {
    render(await tg.connect($('#token').value));
    $('#token').value = '';
    setMsg('#token-msg', '');
  } catch (e) {
    setMsg('#token-msg', String(e.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'err');
  } finally {
    btn.disabled = false;
  }
};
$('#token').onkeydown = (e) => { if (e.key === 'Enter') $('#connect').click(); };

$('#test').onclick = async () => {
  try { await tg.test(); setMsg('#done-msg', 'Sent. Check your phone.', 'ok'); } catch (e) { setMsg('#done-msg', e.message, 'err'); }
};
$('#repair').onclick = async () => render(await tg.repair());
$('#unpair').onclick = async () => { if (confirm('Disconnect your phone and forget the bot token?')) render(await tg.unpair()); };

for (const r of document.querySelectorAll('input[name=when]')) r.onchange = async () => render(await tg.settings({ when: r.value }));
$('#voice-notes').onchange = async (e) => render(await tg.settings({ voiceNotes: e.target.checked }));
$('#away-min').onchange = async (e) => render(await tg.settings({ awayAfterMinutes: Number(e.target.value) }));

tg.onStatus(render);
tg.status().then(render);
