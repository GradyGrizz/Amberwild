function installPioneersBridge(snapshot, roomHost) {
  'use strict';
  const handlers = window.webkit.messageHandlers;
  const bytes = Uint8Array.from(atob(snapshot), character => character.charCodeAt(0));
  const values = new Map(Object.entries(JSON.parse(new TextDecoder().decode(bytes))));

  Object.defineProperty(window, 'PioneersNative', {
    value: Object.freeze({
      roomHost: atob(roomHost ?? ''),
      getItem(key) {
        return values.get(key) ?? null;
      },
      setItem(key, value) {
        values.set(key, value);
        handlers.pioneersSave.postMessage({key, value}).catch(() => {
          window.dispatchEvent(new Event('pioneers-storage-error'));
        });
      },
      playSound(name, volume) {
        handlers.pioneersAudio.postMessage({name, volume}).catch(() => {});
      },
      copyRoomCode(code) {
        return handlers.pioneersCopyRoomCode.postMessage({code});
      }
    })
  });
}
