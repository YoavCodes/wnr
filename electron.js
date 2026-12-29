const electron = require('electron');
const { app, shell, session } = electron;
const remote = require('@electron/remote/main');
const register = require('./main');
let keytar = null;
try { keytar = require('keytar'); } catch { /* Unavailable system keychain */ }

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')//to play sounds

process.env['ELECTRON_DISABLE_SECURITY_WARNINGS'] = 'true';//prevent seeing this meaningless alert

//use native notification, declare package.json/build/appId beforehand
app.on('ready', () => app.setAppUserModelId('com.scrisstudio.wnr'));

//when created the app, triggers
// Every window shows local pages with Node integration, so none of them may be navigated or
// opened to anything else; web and mail links go to the system instead.
const APP_FILE_URL = require('url').pathToFileURL(__dirname).href;
function openOutside(url) {
    if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
}
app.on('web-contents-created', (event, contents) => {
    contents.on('will-navigate', (navigation, url) => {
        if (url.startsWith(APP_FILE_URL + '/')) return;
        navigation.preventDefault();
        openOutside(url);
    });
    contents.setWindowOpenHandler(({ url }) => {
        openOutside(url);
        return { action: 'deny' };
    });
});
// the pages need no web permissions beyond writing the backup tokens to the clipboard
const ALLOWED_PERMISSIONS = ['clipboard-sanitized-write'];

app.on('ready', () => {
    remote.initialize();
    session.defaultSession.setPermissionRequestHandler((contents, permission, callback) => callback(ALLOWED_PERMISSIONS.includes(permission)));
    session.defaultSession.setPermissionCheckHandler((contents, permission) => ALLOWED_PERMISSIONS.includes(permission));

    if (process.env.NODE_ENV === "development") {
        require('electron-debug')({ showDevTools: false });
    }
});

register({
    ...electron,
    mode: process.env.NODE_ENV,
    Store: require('electron-store'),
    i18n: require('i18n'),
    notifier: require('node-notifier'),
    keytar,
    resourceRoot: __dirname,
    enableRemote: contents => remote.enable(contents)
});
