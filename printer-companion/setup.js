const select = document.getElementById('printer');
const save = document.getElementById('save');
const copy = document.getElementById('copy');
const status = document.getElementById('status');

async function show(action) {
  try {
    await action();
  } catch (error) {
    status.textContent = error.message;
  }
}

async function refresh() {
  const { printers, selected } = await window.scaprinPrinter.printers();
  select.replaceChildren(new Option('Choose a physical printer', ''));
  for (const printer of printers) select.add(new Option(printer.displayName || printer.name, printer.name));
  select.value = printers.some(printer => printer.name === selected) ? selected : '';
  save.disabled = !printers.length;
  copy.disabled = !select.value;
  status.textContent = printers.length
    ? 'Select your printer and save before connecting the dashboard.'
    : 'No physical printers were found. Install the printer in Windows, then refresh.';
}

document.querySelector('form').addEventListener('submit', event => {
  event.preventDefault();
  void show(async () => {
    await window.scaprinPrinter.choose(select.value);
    copy.disabled = false;
    status.textContent = 'Printer saved. Copy the connection key and open the shop dashboard.';
  });
});
document.getElementById('refresh').addEventListener('click', () => void show(refresh));
copy.addEventListener('click', () => void show(async () => {
  await window.scaprinPrinter.copy();
  status.textContent = 'Connection key copied.';
}));
void show(refresh);
