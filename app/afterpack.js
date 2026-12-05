// Gives the app exe the AngelHosting icon and name (resedit ships with electron-builder).
const fs = require('fs');
const path = require('path');
exports.default = async function (context) {
  const ResEdit = require(path.join(__dirname, '..', 'eb', 'node_modules', 'resedit'));
  const file = path.join(context.appOutDir, 'AngelHostingAI.exe');
  const exe = ResEdit.NtExecutable.from(fs.readFileSync(file), { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(exe);
  const icon = ResEdit.Data.IconFile.from(fs.readFileSync(path.join(__dirname, 'icon.ico')));
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  for (const g of groups) ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, g.id, g.lang, icon.icons.map(i => i.data));
  for (const info of ResEdit.Resource.VersionInfo.fromEntries(res.entries)) {
    const lang = info.getAllLanguagesForStringValues()[0];
    info.setStringValues(lang, { ProductName: 'AngelHosting AI', FileDescription: 'AngelHosting AI', CompanyName: 'AngelHosting', LegalCopyright: 'AngelHosting' });
    info.setFileVersion(1, 0, 0, 0, lang.lang);
    info.setProductVersion(1, 0, 0, 0, lang.lang);
    info.outputToResourceEntries(res.entries);
  }
  res.outputResource(exe);
  fs.writeFileSync(file, Buffer.from(exe.generate()));
};
