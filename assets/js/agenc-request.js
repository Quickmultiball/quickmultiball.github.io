// Writes the request for AgenC Desktop on the buyer information pages. Sends nothing, stores nothing.
document.querySelectorAll('.agenc-request').forEach((form) => {
  const box = form.querySelector('.agenc-out'), text = form.querySelector('textarea'), copy = form.querySelector('[data-copy]'), word = copy.textContent;
  const hide = () => { box.hidden = true; text.value = ''; copy.textContent = word; };
  form.addEventListener('input', hide); // a changed form never leaves an old text behind
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const f = form.elements, job = form.dataset.product === 'oneup'
      ? { session: f.session.value, family: f.family.value, sound: f.sound.value.trim(), sound_rights: f.sound_rights.checked, start: Number(f.start.value) }
      : { picture: f.picture.value };
    if (f.start_now.checked) job.start_now = form.dataset.consent;
    text.value = JSON.stringify(job, null, 2);
    box.hidden = false;
    text.focus(); text.select(); text.scrollTop = 0;
  });
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(text.value); } catch { text.select(); document.execCommand('copy'); }
    copy.textContent = copy.dataset.done;
  });
});
