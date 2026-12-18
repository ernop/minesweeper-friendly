'use strict';
// A page starts a worker by the ?v= tag of the release it was written for,
// but the server sends the worker it holds now: a tab opened before a deploy
// that first starts a worker afterwards would get code whose messages it may
// not send or read. Each worker names its own tagged URL here, before loading
// anything else, and stops when the page asked for another tag; the page
// reports a worker error with its Reload button, or the error bar shows it.
function stopUnlessPageMatches(ownUrl) {
  const [ownName, ownQuery] = ownUrl.split('?');
  const ownTag = new URLSearchParams(ownQuery).get('v');
  const startedName = self.location.pathname.split('/').pop();
  if (startedName !== ownName || ownTag === null) {
    throw new Error(`${startedName} names itself ${ownUrl}`);
  }
  const askedTag = new URLSearchParams(self.location.search).get('v');
  if (askedTag !== ownTag) {
    throw new Error(`This page is from another release than the server's ${ownName} `
      + `(the page asked for ${askedTag}, the server has ${ownTag}); reload the page.`);
  }
}
