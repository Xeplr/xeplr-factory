// A RECORDER'S SIGNED LINK, ready made — the function a recorder's uploadFrom
// names (event "uploadLink", POST /factory/upload-link/:key), so the whole
// video goes straight from the browser to an S3 bucket. An app registers it
// with @xeplr/actions and names it on its screen:
//
//   actions.register(factory.uploadLinkFunction({ name: 'interviewUploadLink',
//     connection: async (ctx) => '<a saved S3 connection's id>',   // or the id itself
//     folder:     (ctx) => 'interviews',                            // optional
//     fileName:   (ctx) => ctx.user.id + '.webm' }))                 // optional
//
//   connection  which saved S3 connection (@xeplr/connections) the video goes
//               to: its id, or a function of ctx answering it — e.g. the one
//               the record the person is on keeps. Opened here; the browser
//               gets a link, never the key.
//   folder      a folder under the connection's own (default: none)
//   fileName    the file's name (default: the caller's id, with .webm or .mp4
//               from the video's type)
//   expiresIn   seconds the link works (default 3600)
//
// The link is @xeplr/actions `s3-upload-link`'s (2.19+): one PUT, of exactly
// the size the recorder says, of that type.

var DEFAULT_SECONDS = 3600;

function refuse(message) {
  var err = new Error(message);
  err.status = 400;
  return err;
}

/** A value given as itself or as a function of ctx. */
async function valueOf(v, ctx) {
  return typeof v === 'function' ? v(ctx) : v;
}

function uploadLinkFunction(opts) {
  var o = opts || {};
  if (!o.name) throw new Error('uploadLinkFunction({ name, connection, folder?, fileName?, expiresIn? }) — the function\'s name, as the recorder\'s uploadFrom says it');
  if (!o.connection) throw new Error('uploadLinkFunction: say which S3 connection — its id, or (ctx) → its id');

  return {
    name: o.name,
    event: 'uploadLink',
    description: 'A signed link a recorder sends its whole video to, straight to an S3 bucket.',
    execute: async function(ctx) {
      var actions = require('@xeplr/actions');
      if (!actions.builtins || !actions.builtins.s3UploadLink) throw new Error('uploadLinkFunction needs @xeplr/actions 2.19 or later (s3-upload-link)');
      var id = await valueOf(o.connection, ctx);
      if (!id) throw refuse('There is no S3 connection to send the video to.');
      var login = await require('@xeplr/connections').resolveConnection(String(id));
      if (!login) throw refuse('The S3 connection could not be opened.');
      var query = (ctx && ctx.query) || {};
      var contentType = query.contentType || 'video/webm';
      var name = await valueOf(o.fileName, ctx);
      if (!name) name = String((ctx && ctx.user && ctx.user.id) || 'recording') + (/mp4/.test(contentType) ? '.mp4' : '.webm');
      var run = await actions.runAction(actions.builtins.s3UploadLink, {
        connection: login,
        folder: (await valueOf(o.folder, ctx)) || undefined,
        name: name,
        contentType: contentType,
        bytes: query.bytes || undefined,
        expiresIn: o.expiresIn || DEFAULT_SECONDS
      });
      if (run.status !== 'success') throw (run.error instanceof Error ? run.error : new Error((run.error && run.error.message) || 'The S3 link could not be made.'));
      return run.output;
    }
  };
}

module.exports = { uploadLinkFunction: uploadLinkFunction };
