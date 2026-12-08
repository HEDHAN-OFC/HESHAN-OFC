// අලුත් command එකක් හදන්න මේක copy කරලා නම වෙනස් කරන්න (ෆයිල් නම _ නැතුව)
module.exports = {
  name: 'hello',            // .hello
  aliases: ['hi'],          // .hi
  desc: 'Say hello',
  cat: 'General',           // menu එකේ කොටස
  owner: false,             // true = owner ට විතරයි
  dev: false,               // true = developer ට විතරයි
  async run(x) {
    // x = { sock, entry, m, c, jid, args, s (settings), isDev, isOwner, reply }
    await x.reply('Hello! 👋');
  }
};
