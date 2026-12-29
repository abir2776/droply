const assignments = document.getElementById('assignments');
const languageSelect = document.getElementById('language');
const save = document.getElementById('save');
const status = document.getElementById('status');
const sizes = ['A4', 'A3', 'Letter', 'Legal'];

const text = {
  en: {
    language: 'Language',
    intro: 'Assign a Windows printer to each paper size you offer. Load the matching paper in each printer.',
    save: 'Save printers',
    refresh: 'Refresh printers',
    pair: 'Get a pairing code from Printer setup on your shop dashboard.',
    connect: 'Connect',
    connectTitle: 'Pair this computer',
    paired: 'Shop paired. Closing this window keeps Scaprin Print running in the system tray.',
    placeholder: 'Unavailable',
    unavailable: 'No physical printers were found. Install a Windows printer, then refresh.',
    saved: 'Printer assignments saved.',
    error: 'Could not save printer assignments.',
  },
  bn: {
    language: 'ভাষা',
    intro: 'যেসব মাপে প্রিন্ট করবেন, প্রতিটি মাপের জন্য একটি উইন্ডোজ প্রিন্টার বেছে নিন। প্রিন্টারে সেই মাপের কাগজ রাখুন।',
    save: 'প্রিন্টার সংরক্ষণ করুন',
    refresh: 'প্রিন্টারের তালিকা রিফ্রেশ করুন',
    pair: 'দোকানের ড্যাশবোর্ডে প্রিন্টার সেটআপ থেকে সংযোগ কোড নিন।',
    connect: 'সংযোগ করুন',
    connectTitle: 'এই কম্পিউটার সংযুক্ত করুন',
    paired: 'দোকান সংযুক্ত হয়েছে। এই উইন্ডো বন্ধ করলেও অ্যাপটি সিস্টেম ট্রেতে চলবে।',
    placeholder: 'পাওয়া যাচ্ছে না',
    unavailable: 'কোনো প্রিন্টার পাওয়া যায়নি। উইন্ডোজে প্রিন্টার ইনস্টল করে তালিকা রিফ্রেশ করুন।',
    saved: 'প্রিন্টারের মাপ সংরক্ষণ করা হয়েছে।',
    error: 'প্রিন্টারের মাপ সংরক্ষণ করা যায়নি।',
  },
};

let language = localStorage.getItem('scaprin-printer-language');
if (!['en', 'bn'].includes(language)) language = navigator.language.startsWith('bn') ? 'bn' : 'en';
let message = '';
let details = '';

function renderLanguage() {
  document.documentElement.lang = language;
  languageSelect.value = language;
  languageSelect.setAttribute('aria-label', text[language].language);
  for (const id of ['intro', 'save', 'refresh', 'pair', 'connect', 'connectTitle']) document.getElementById(id).textContent = text[language][id];
  for (const select of assignments.querySelectorAll('select')) select.options[0].text = text[language].placeholder;
  status.textContent = message === 'error' && language === 'en' ? details : text[language][message] || '';
}

async function run(action) {
  try {
    await action();
  } catch (error) {
    details = error.message.replace(/^Error invoking remote method '[^']+': Error: /, '');
    message = 'error';
  }
  renderLanguage();
}

async function refresh() {
  const { printers, selected } = await window.scaprinPrinter.printers();
  assignments.replaceChildren();
  for (const size of sizes) {
    const label = document.createElement('label');
    label.textContent = size;
    const select = document.createElement('select');
    select.name = size;
    select.add(new Option(text[language].placeholder, ''));
    for (const printer of printers) select.add(new Option(printer.displayName || printer.name, printer.name));
    select.value = printers.some(printer => printer.name === selected[size]) ? selected[size] : '';
    label.append(select);
    assignments.append(label);
  }
  save.disabled = false;
  message = printers.length ? '' : 'unavailable';
}

languageSelect.addEventListener('change', () => {
  language = languageSelect.value;
  localStorage.setItem('scaprin-printer-language', language);
  renderLanguage();
});
document.getElementById('printers').addEventListener('submit', event => {
  event.preventDefault();
  const data = [...new FormData(event.currentTarget)].filter(([, value]) => value);
  save.disabled = true;
  void run(async () => {
    await window.scaprinPrinter.choose(Object.fromEntries(data));
    message = 'saved';
  }).finally(() => { save.disabled = false; });
});
document.getElementById('refresh').addEventListener('click', () => void run(refresh));
document.getElementById('connection').addEventListener('submit', event => {
  event.preventDefault();
  const button = document.getElementById('connect');
  const input = document.getElementById('code');
  button.disabled = true;
  input.disabled = true;
  void run(async () => {
    await window.scaprinPrinter.pair(input.value);
    input.value = '';
    message = 'paired';
  }).finally(() => { button.disabled = false; input.disabled = false; });
});
renderLanguage();
void run(refresh);
