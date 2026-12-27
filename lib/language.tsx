'use client';

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import translations from './bangla.json';

export type Language = 'en' | 'bn';
type Values = Record<string, string | number>;
const bangla: Record<string, string> = translations;
const token = /\{(\w+)\}/g;
const messagePatterns = Object.keys(bangla).filter(key => /\{\w+\}/.test(key)).map(key => {
  const parts = key.split(token);
  const pattern = parts.map((part, index) => index % 2
    ? '(.*?)'
    : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('');
  return { key, names: parts.filter((_, index) => index % 2), pattern: new RegExp(`^${pattern}$`) };
});
const bengaliDigits = '০১২৩৪৫৬৭৮৯';
const localDigits = (text: string) => text.replace(/\d/g, digit => bengaliDigits[Number(digit)]);
export const asciiDigits = (text: string) => text.replace(/[০-৯]/g, digit => String(bengaliDigits.indexOf(digit)));

function translate(language: Language, key: string, values?: Values) {
  if (!values && language === 'bn' && !Object.hasOwn(bangla, key)) {
    for (const { key: template, names, pattern } of messagePatterns) {
      const match = pattern.exec(key);
      if (match) return translate(language, template, Object.fromEntries(names.map((name, index) => [name, match[index + 1]])));
    }
    return key;
  }
  const output = language === 'bn' && Object.hasOwn(bangla, key) ? bangla[key] : key;
  return values ? output.replace(token, (whole, name: string) => {
    const value = values[name];
    if (value === undefined) return whole;
    return language === 'bn' && (typeof value === 'number' || ['count', 'page', 'size', 'percent', 'status'].includes(name))
      ? localDigits(String(value))
      : String(value);
  }) : output;
}

function errorMessage(language: Language, message: string) {
  const result = translate(language, message);
  if (language === 'en' || result !== message || !message) return result;
  const sentences = message.split(/(?<=\.)\s+/);
  if (sentences.length > 1) {
    const local = sentences.map(sentence => translate(language, sentence));
    if (local.every((text, index) => text !== sentences[index])) return local.join(' ');
  }
  return bangla['Something went wrong. Please try again.'];
}

const languageKey = 'scaprin-language';
type LanguageState = {
  language: Language;
  changeLanguage: (language: Language) => void;
  t: (key: string, values?: Values) => string;
  errorText: (message: string) => string;
  digits: (value: string | number | null) => string;
};
const LanguageContext = createContext<LanguageState | null>(null);

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [language, setLanguage] = useState<Language>('en');

  useEffect(() => {
    try {
      if (localStorage.getItem(languageKey) === 'bn') {
        document.documentElement.lang = 'bn';
        setLanguage('bn');
      }
    } catch { /* The selector still works when browser storage is unavailable. */ }
  }, []);

  const state = useMemo<LanguageState>(() => ({
    language,
    changeLanguage(next) {
      document.documentElement.lang = next;
      try { localStorage.setItem(languageKey, next); } catch {}
      setLanguage(next);
    },
    t: (key, values) => translate(language, key, values),
    errorText: message => errorMessage(language, message),
    digits: value => value === null ? '—' : language === 'bn' ? localDigits(String(value)) : String(value),
  }), [language]);

  return <LanguageContext.Provider value={state}>{children}</LanguageContext.Provider>;
}

export function useLanguage() {
  const state = useContext(LanguageContext);
  if (!state) throw new Error('LanguageProvider is required.');
  return state;
}

export function LanguageSelect() {
  const { language, changeLanguage, t } = useLanguage();
  return <select className="language-select" aria-label={t('Language')} value={language}
    onChange={event => changeLanguage(event.target.value === 'bn' ? 'bn' : 'en')}>
    <option value="en" lang="en">English</option>
    <option value="bn" lang="bn">বাংলা</option>
  </select>;
}
