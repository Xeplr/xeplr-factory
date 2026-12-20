// A request's stop signal: aborted when the caller goes away before the
// answer is sent, so whatever it was waiting for (a database's table list, a
// Slack channel list) stops too — not only our side.

/** An AbortSignal aborted when `res` closes unanswered. */
function stopWhenGone(req, res) {
  var ctl = new AbortController();
  res.on('close', function() { if (!res.writableFinished) ctl.abort(new Error('The request was closed')); });
  return ctl.signal;
}

module.exports = stopWhenGone;
