import ar from "../../locales/ar.json";
import en from "../../locales/en.json";
import es from "../../locales/es.json";
import fr from "../../locales/fr.json";
import ko from "../../locales/ko.json";
import pt from "../../locales/pt-BR.json";
import vi from "../../locales/vi.json";
import zhCN from "../../locales/zh-CN.json";
import zhTW from "../../locales/zh-TW.json";

export const catalogs: Record<string, Record<string, string>> = {
  ar, en, es, fr, ko, "pt-BR": pt, vi, "zh-CN": zhCN, "zh-TW": zhTW,
};

// Only the read-only subset of i18n used by wnr. Never create locale files
// in the installed application when a translation is missing.
export function language() {
  let selected = catalogs.en!;
  let locale = "en";
  let missing: (lang: string, key: string) => string = (_, key) => key;
  return {
    configure(options: { missingKeyFn: typeof missing }) { missing = options.missingKeyFn; },
    setLocale(key: string) {
      locale = Object.hasOwn(catalogs, key) ? key : "en";
      selected = catalogs[locale]!;
    },
    __(key: string, ...values: unknown[]) {
      const text = Object.hasOwn(selected, key) ? selected[key]! : missing(locale, key);
      return values.length ? text.replace(/%s/g, () => String(values.shift())) : text;
    },
  };
}
