import { expect, test } from "bun:test";
import { allowedAction, allowedLink, allowedRequest, canLoad, pages } from "../src/protocol";
import { catalogs, language } from "../src/language";
import { LANGUAGE_CODES } from "../../language.js";

test("home can navigate to the timer and statistics, never a privileged panel", () => {
  expect(canLoad("index.html", "timer.html")).toBeTrue();
  expect(canLoad("timer.html", "statistics.html")).toBeTrue();
  expect(canLoad("statistics.html", "index.html")).toBeTrue();
  for (const page of pages) {
    expect(canLoad(page, "preferences.html")).toBe(page === "preferences.html");
    expect(canLoad(page, "custom-dialog.html")).toBe(page === "custom-dialog.html");
    expect(canLoad(page, "../preferences.html")).toBeFalse();
    expect(canLoad(page, "https://example.org/")).toBeFalse();
  }
});

test("settings credentials and dialog confirmations require independent peers", () => {
  for (const page of pages) {
    expect(allowedRequest(page, "webdav-config:setPassword")).toBe(page === "preferences.html");
    expect(allowedRequest(page, "webdav-sync-upload")).toBe(page === "preferences.html");
    expect(allowedAction(page, "custom-dialog-action")).toBe(page === "custom-dialog.html");
    expect(allowedAction(page, "delete-all-data")).toBe(page === "preferences.html");
    expect(allowedRequest(page, "week-start")).toBe(page === "statistics.html");
    expect(allowedAction(page, "error")).toBeFalse();
    expect(allowedAction(page, "newListener")).toBeFalse();
  }
  expect(allowedAction("timer.html", "floating-heartbeat")).toBeTrue();
  expect(allowedAction("floating.html", "floating-conversation")).toBeTrue();
  expect(allowedAction("floating.html", "locker-passcode")).toBeFalse();
  expect(allowedAction("external-title.html", "sync-timer-win-title")).toBeTrue();
});

test("links only open web and email destinations without credentials", () => {
  expect(allowedLink("https://getwnr.com/")).toBeTrue();
  expect(allowedLink("mailto:info@example.org")).toBeTrue();
  for (const url of ["file:///etc/passwd", "javascript:alert()", "views://wnr/index.html",
      "https://user:pass@example.org", null, "not a link"]) expect(allowedLink(url)).toBeFalse();
});

test("the shared language list and formatter use bundled translations", () => {
  const i18n = language();
  expect(Object.keys(catalogs).sort()).toEqual([...LANGUAGE_CODES].sort());
  for (const locale of LANGUAGE_CODES) {
    i18n.setLocale(locale);
    expect(i18n.__("settings")).toBe(catalogs[locale]!.settings);
  }
  i18n.setLocale("constructor");
  expect(i18n.__("stats-more-than-yesterday", "4h")).toBe("4h more than yesterday");
  i18n.configure({ missingKeyFn: (locale, key) => locale + "." + key });
  expect(i18n.__("missing-key")).toBe("en.missing-key");
});
