// SCREEN FUNCTIONS for a list of message designs — an app registers them with
// @xeplr/actions and names them on its screen:
//
//   factory.designFunctions({ kind: 'slack', list: 'designList', remove: 'removeDesign',
//                             usedBy: async (designId) → ['Shipping line 1', …],
//                             when: (at) → '11 Dec, 12:08 pm' })
//
//   list    (listRows)  the company's designs of that kind: id, name,
//                       blocksText (a text design: its words, cut), usedBy, usedByText, changedAt,
//                       changedText; search by name; one row for a press (query.row)
//   remove  (button)    turn one off — refused while `usedBy` names anything
//
// `usedBy` is the app's: only it knows what sends with a design.

function designFunctions(designsOf, opts) {
  var o = opts || {};
  if (!o.list) throw new Error('designFunctions({ kind?, list, remove?, usedBy?, when? }) — the list function\'s name');
  var kind = o.kind || 'slack';
  var usedBy = typeof o.usedBy === 'function' ? o.usedBy : async function() { return []; };
  var when = typeof o.when === 'function' ? o.when : function(at) { return at ? new Date(at).toISOString().slice(0, 16).replace('T', ' ') : ''; };

  var out = [{
    name: o.list,
    event: 'listRows',
    description: 'The ' + kind + ' message designs, A→Z, with what sends with each.',
    execute: async function(ctx) {
      var designs = designsOf();
      var q = (ctx && ctx.query) || {};
      var all = await designs.list(kind, { q: q.q });
      if (q.row) all = all.filter(function(d) { return d.id === String(q.row); });
      var rows = [];
      for (var i = 0; i < all.length; i++) {
        var d = await designs.get(kind, all[i].id);
        var blocks = (d.document && d.document.blocks) || [];
        var words = d.document && typeof d.document.text === 'string' ? d.document.text.replace(/\s+/g, ' ').trim() : '';
        var used = await usedBy(d.id);
        rows.push({
          id: d.id, name: d.name,
          // What it is, in a few words: a Slack design's blocks, a text design's words.
          blocksText: kind === 'text' ? (words.length > 60 ? words.slice(0, 59) + '…' : words) : blocks.length + ' block' + (blocks.length === 1 ? '' : 's'),
          usedBy: used.length,
          usedByText: used.length ? used.join(', ') : 'Not used yet',
          changedAt: d.changedAt, changedText: when(d.changedAt)
        });
      }
      return { rows: rows };
    }
  }];

  if (o.remove) {
    out.push({
      name: o.remove,
      event: 'button',
      description: 'Deletes a design nothing sends with.',
      inputSchema: [],
      execute: async function(args) {
        var s = args.system;
        var used = await usedBy(s.id);
        if (used.length) s.reject('In use by ' + used.join(', ') + '. Choose another design there first.');
        try {
          await designsOf().remove(kind, s.id);
        } catch (err) {
          if (err.status && err.status < 500) s.reject(err.message);
          throw err;
        }
        return { message: 'Deleted' };
      }
    });
  }
  return out;
}

module.exports = { designFunctions: designFunctions };
