const select = document.getElementById('printer');
const languageSelect = document.getElementById('language');
const save = document.getElementById('save');
const copy = document.getElementById('copy');
const status = document.getElementById('status');

const text = {
  en: {
    language: 'Language',
    intro: 'Choose the printer connected to this computer. Keep this app running while you use the Scaprin shop dashboard.',
    'printer-label': 'Windows printer',
    save: 'Use this printer',
    refresh: 'Refresh printers',
    pair: 'Copy the connection key and paste it into Connect printer on your shop dashboard.',
    copy: 'Copy connection key',
    placeholder: 'Choose a physical printer',
    found: 'Select your printer and save before connecting the dashboard.',
    unavailable: 'No physical printers were found. Install the printer in Windows, then refresh.',
    saved: 'Printer saved. Copy the connection key and open the shop dashboard.',
    copied: 'Connection key copied.',
    error: 'Could not finish printer setup. Check your Windows printer and try again.',
  },
  bn: {
    language: 'ভাষা',
    intro: 'এই কম্পিউটারে সংযুক্ত প্রিন্টারটি বেছে নিন। Scaprin-এর দোকানের ড্যাশবোর্ড ব্যবহারের সময় এই অ্যাপটি চালু রাখুন।',
    'printer-label': 'উইন্ডোজ প্রিন্টার',
    save: 'এই প্রিন্টার ব্যবহার করুন',
    refresh: 'প্রিন্টারের তালিকা রিফ্রেশ করুন',
    pair: 'সংযোগ কী কপি করে দোকানের ড্যাশবোর্ডের ‘প্রিন্টার সংযোগ করুন’ অংশে পেস্ট করুন।',
    copy: 'সংযোগ কী কপি করুন',
    placeholder: 'একটি ফিজিক্যাল প্রিন্টার বেছে নিন',
    found: 'ড্যাশবোর্ড সংযোগের আগে প্রিন্টার বেছে নিয়ে সংরক্ষণ করুন।',
    unavailable: 'কোনো ফিজিক্যাল প্রিন্টার পাওয়া যায়নি। উইন্ডোজে প্রিন্টার ইনস্টল করে তালিকা রিফ্রেশ করুন।',
    saved: 'প্রিন্টার সংরক্ষণ হয়েছে। সংযোগ কী কপি করে দোকানের ড্যাশবোর্ড খুলুন।',
    copied: 'সংযোগ কী কপি হয়েছে।',
    error: 'প্রিন্টার সেটআপ সম্পন্ন হয়নি। উইন্ডোজের প্রিন্টার পরীক্ষা করে আবার চেষ্টা করুন।',
  },
};

let current = ['en', 'bn'].includes(localStorage.getItem('scaprin-printer-language'))
  ? localStorage.getItem('scaprin-printer-language')
  : navigator.language.startsWith('bn') ? 'bn' : 'en';
let message = '';
let details = '';

function renderLanguage() {
  document.documentElement.lang = current;
  languageSelect.value = current;
  languageSelect.setAttribute('aria-label', text[current].language);
  for (const id of ['intro', 'printer-label', 'save', 'refresh', 'pair', 'copy']) {
    document.getElementById(id).textContent = text[current][id];
  }
  if (select.options.length) select.options[0].text = text[current].placeholder;
  status.textContent = message === 'error' && current === 'en' ? details : text[current][message] || '';
}

function showStatus(key) {
  message = key;
  renderLanguage();
}

async function show(action) {
  try {
    await action();
  } catch (error) {
    details = error.message;
    showStatus('error');
  }
}

async function refresh() {
  const { printers, selected } = await window.scaprinPrinter.printers();
  select.replaceChildren(new Option(text[current].placeholder, ''));
  for (const printer of printers) select.add(new Option(printer.displayName || printer.name, printer.name));
  select.value = printers.some(printer => printer.name === selected) ? selected : '';
  save.disabled = !printers.length;
  copy.disabled = !select.value;
  showStatus(printers.length ? 'found' : 'unavailable');
}

languageSelect.addEventListener('change', () => {
  current = languageSelect.value;
  localStorage.setItem('scaprin-printer-language', current);
  renderLanguage();
});
document.querySelector('form').addEventListener('submit', event => {
  event.preventDefault();
  void show(async () => {
    await window.scaprinPrinter.choose(select.value);
    copy.disabled = false;
    showStatus('saved');
  });
});
document.getElementById('refresh').addEventListener('click', () => void show(refresh));
copy.addEventListener('click', () => void show(async () => {
  await window.scaprinPrinter.copy();
  showStatus('copied');
}));
renderLanguage();
void show(refresh);
