const form = document.querySelector('form');
const address = document.querySelector('#server');
const error = document.querySelector('#error');
const button = form.querySelector('button[type=submit]');
const cancel = document.querySelector('#cancel');
const params = new URLSearchParams(location.search);

function showError(message) {
  error.textContent = message;
  error.hidden = !message;
}

address.value = params.get('server') ?? '';
showError(params.get('error') ?? '');

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  showError('');
  address.readOnly = true;
  button.disabled = true;
  button.textContent = 'Connecting…';
  cancel.hidden = false;
  let message;
  try {
    message = await window.connection.connect(address.value);
  } catch {
    message = 'Could not connect. Try again.';
  }
  if (message) {
    showError(message);
    address.readOnly = false;
    button.disabled = false;
    button.textContent = 'Connect';
    cancel.hidden = true;
  }
});

cancel.addEventListener('click', () => window.connection.cancel());
if (params.has('auto')) window.addEventListener('load', () => form.requestSubmit(), { once: true });
