import { kitTextOnly, kitVariant } from './devices.js';
import { reproductionFields } from './report.js';
import { configuration, systemPlatforms } from './configuration.js';

const clean=value=>String(value??'').replace(/\s+/g,' ').trim();
const quote=text=>text.split(/\r?\n/).map(line=>'> '+line).join('\n');

function applies(device,platform) {
  return device===platform || (device==='web' && ['pc','mobile'].includes(platform)) ||
    (device==='app' && ['android','ios'].includes(platform));
}

const media=file=>'> Материал · '+file.name+' · '+clean(file.label);

// Read the normalized bug from report.json, including reports published before
// per-system retests existed. An available variant is not proof of reproduction.
export function systemRetest(bug) {
  const groups=new Map();
  for(const row of bug.systems??[]) {
    const platform=row.platform;
    if(!groups.has(platform)) groups.set(platform,new Set());
    const details=configuration(row);
    if(details) groups.get(platform).add(details);
  }
  if(!groups.size) groups.set('unknown',new Set());
  const files=bug.attachments??[];
  const blocks=['## Баг '+bug.id,quote(clean(bug.title))];
  for(const [platform,configs] of groups) {
    blocks.push('### '+systemPlatforms[platform]);
    if(configs.size) blocks.push([...configs].map(c=>'- '+c).join('\n'));
    if(platform==='unknown') blocks.push('Уточни платформу перед проверкой.');
    const summary=kitVariant(kitTextOnly(bug.summary),platform);
    if(summary) blocks.push(quote(summary));
    const fields=reproductionFields(bug,platform,true);
    for(const [label,text] of fields) blocks.push(quote(label+'\n'+text));
    for(const file of files) if(applies(file.device,platform)) blocks.push(media(file));
  }
  const common=files.filter(f=>f.device==='all');
  if(common.length) blocks.push('### Общие материалы бага',...common.map(media));
  if(bug.history?.length) blocks.push('### Предыдущие ретесты',quote(kitTextOnly(bug.history.join('\n'))));
  return blocks.join('\n\n');
}
