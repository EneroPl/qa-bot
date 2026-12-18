// Standalone QA Hub device and caption rules for text-only retests.
const kitDevices={
  all:['Все устройства','Проверь отдельно браузер ПК, мобильное приложение Android и мобильное приложение iOS. Настройки окна и масштаб браузера применяй только на ПК.'],
  pc:['Браузер ПК','Проверяй только в браузере на ПК. Укажи браузер, версию, ОС, размер окна и масштаб. Воспроизводи действия мышью и клавиатурой.'],
  android:['Мобильное приложение Android','Проверяй только в приложении Android. Укажи модель, версию Android и сборку приложения. Используй касания, системную кнопку или жест «Назад».'],
  ios:['Мобильное приложение iOS','Проверяй только в приложении iOS. Укажи модель, версию iOS и сборку приложения. Используй касания и навигацию iOS.']
};
function kitPlatforms(text){
  const tags=new Set();
  for(const token of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)){
    if(['pc','desktop','пк','десктоп'].includes(token))tags.add('pc');
    if(['андроид','android'].includes(token))tags.add('android');
    if(['ios','iphone','ipad','айос'].includes(token))tags.add('ios')
  }
  return tags
}
function kitMatches(text,device){
  if(device==='all')return true;
  const tags=kitPlatforms(text);
  return !tags.size||tags.has(device)
}
// Only remove browser setup. Dimensions of UI elements, gestures and recorded results are evidence.
const kitWindowSetting=(()=>{
  const target=String.raw`(?:окн[аоеу]|экран(?:а|е)?|вьюпорт[ае]?|viewport)(?:\s+браузера)?`;
  const dimension=String.raw`(?:ширин[аыуе]|высот[аыуе]|размер[аы]?|разрешени[ея])`;
  const unit=String.raw`(?:css\s*)?(?:px|пиксел(?:ей|я|ь))`;
  const pixels=String.raw`\d{2,5}(?:\s*[xх×*]\s*\d{2,5})?(?:\s*${unit})?`;
  // A plain count ("на экране 20 карточек") isn't a screen size.
  const size=String.raw`\d{2,5}\s*(?:[xх×*]\s*\d{2,5}(?:\s*${unit})?|${unit})`;
  const value=String.raw`\s*(?:(?:[:=—-]|до|в|на|равн[оа])\s*)?`;
  const resize=String.raw`(?:задать|задай(?:те)?|выстав(?:ить|ьте|ь)|установ(?:ить|ите|и)|постав(?:ить|ьте|ь)|измен(?:ить|ите|и)|уменьш(?:ить|ите|и)|суз(?:ить|ьте|ь)|выбрать|выбери(?:те)?)`;
  const setting=[
    dimension+String.raw`\s+`+target+value+pixels,
    target+String.raw`\s+(?:шириной|высотой|размером|с разрешением)`+value+pixels,
    target+value+size,
    String.raw`(?:ширин[аеуы]|высот[аеуы]|разрешени[ея])`+value+size,
    String.raw`(?:масштаб(?:е|ом)?|zoom)(?:\s+(?:браузера|страницы|окна))?`+value+String.raw`\d+(?:[.,]\d+)?\s*%`,
    String.raw`(?:dpr|devicePixelRatio)`+value+String.raw`\d+(?:[.,]\d+)?`,
    String.raw`${resize}\s+(?:${dimension}\s+${target}|окно браузера|масштаб браузера|viewport)(?=[.,;!]|$)`,
    String.raw`(?:откр(?:ыть|ойте|ой)|запуст(?:ить|ите|и))\s+(?:devtools|инструменты разработчика)`,
    String.raw`(?:включ(?:ить|ите|и)|активир(?:овать|уйте|уй))\s+(?:режим\s+)?(?:эмуляци[ию] (?:мобильного устройства|телефона)|device toolbar)`
  ];
  const prefix=String.raw`(?:(?:при|с|на|в|для|${resize})\s+)?`;
  return new RegExp(String.raw`(?<![\p{L}\p{N}])`+prefix+'(?:'+setting.join('|')+')','giu')
})();

function kitMobileText(lines){
  const out=[];
  let protectedField=false,skipped=0;
  for(const line of lines){
    const header=line.trim().replace(/^(?:#+\s*|[-*]\s+|\*\*)/,'');
    if(/^(?:ожидаемый результат|фактический результат|медиа|ретесты?)(?:$|[\s:*])/i.test(header))protectedField=true;
    if(/^(?:окружение|описание|шаги|общие шаги|для всех|общее)(?:$|[\s:*])/i.test(header))protectedField=false;
    if(protectedField){out.push(line);continue}
    // Preserve the rest of a step when a setup sentence precedes the real action.
    const [,tag,number,body]=line.match(/^(\s*(?:\[[^\]]+\]\s*|(?:Android|iOS)\s*:\s*)?(?:[-•*]\s+)?)(\d{1,3}[.)]\s+)?(.*)$/is);
    if((!number&&body.trim())||parseInt(number,10)===1)skipped=0;
    let text=body.replace(kitWindowSetting,'');
    if(text!==body){
      text=text.replace(/\(\s*\)/g,'').trim().replace(/\s+([,;.!])/g,'$1')
        .replace(/[,;]+(?=[,;.]|$)/g,'').replace(/\.{2,}/g,'.')
        .replace(/([.!?])\s{2,}(\p{Ll})/gu,(_,mark,c)=>mark+' '+c.toUpperCase())
        .replace(/^[\s,;:.—-]+/,'').replace(/^и(?:\s+|[.]?$)/i,'').replace(/\s+и[ .]*$/i,'.').trim();
      if(!text||/^(?:проверить|проверьте|проверь|открыть|откройте|открой)\.?$/i.test(text)){
        if(number)skipped++;
        continue
      }
      text=text[0].toUpperCase()+text.slice(1)
    }
    const step=number&&skipped?number.replace(/^\d+/,n=>String(Math.max(1,Number(n)-skipped))):number;
    out.push(tag+(step||'')+text)
  }
  // Drop a setup heading only if filtering removed all of its content.
  return out.filter((line,i)=>{
    if(!/^(?:окружение|шаги(?: воспроизведения)?):?$/i.test(line.trim()))return true;
    return i+1<out.length&&!/^(?:описание|шаги|ожидаемый результат|фактический результат|медиа|ретесты?)(?:$|[:\s])/i.test(out[i+1])
  }).join('\n').trim()
}

const kitField=/^(?:окружение|описание|шаги(?: воспроизведения)?|ожидаемый результат|фактический результат|медиа(?: в отчёте QA)?|ретест|общие шаги|для всех|общее)(?:$|\s*[:(·—-])/i;

// Planfix stores pasted captions as ordinary lines, independently of the files.
function kitTextOnly(text){
  if(!text)return '';
  const lines=[];
  let media=false;
  for(const line of text.split(/\r\n?|\n|\u2028|\u2029/)){
    const raw=line.trim().replace(/^(?:>\s*|#{1,6}\s+|[-*•]\s+|\d+[.)]\s+)+/,'')
      .replace(/^\[(?:ПК|PC|Android|iOS)\]\s*/i,'').replace(/\*\*/g,'').trim();
    if(/^(?:медиа(?: в отчёте QA)?|вложения|скриншоты(?: и видео)?)\s*(?:$|:|·)/i.test(raw)){
      media=true;
      continue
    }
    // A decimal size ("Видео 3.5 МБ") and steps about taking screenshots are not captions.
    if(/^(?:видео|скрин(?:шот)?|изображение)\s*№?\s*\d+(?:\.(?!\d)|\s*[):·—–-]|$)/i.test(raw))continue;
    if(/^!\[.*\]\(.*\)$/.test(raw))continue;
    if(media){
      const nextField=kitField.test(raw)||/^(?:воспроизведение|ретесты|повторная проверка|примечание)(?:$|:)/i.test(raw);
      if(raw&&!nextField&&!/^\s*(?:#{1,6}\s|\d+[.)]\s)/.test(line))continue;
      media=false
    }
    lines.push(line)
  }
  return lines.join('\n').trim()
}

function kitVariant(text,device){
  if(device==='all'||!text)return text;
  // Only explicit platform headings start a section. Preserve unmarked common instructions.
  const out=[];
  let keep=true,media=false;
  for(const line of text.split(/\r?\n/)){
    const raw=line.trim().replace(/^#{1,6}\s+|^\*\*|\*\*$/g,'').trim();
    const part=raw.match(/^\[([^\]]+)\]\s*(.*)$/);
    if(part&&kitPlatforms(part[1]).size&&part[2]){
      if(kitMatches(part[1],device))out.push(line);
      continue
    }
    const heading=raw.replace(/^\[|\]$|:$/g,'').trim();
    const isField=kitField.test(heading);
    const label=heading.match(/^(?:(?:браузер|мобильное приложение|приложение)\s+)?(пк|pc|desktop|android|андроид|ios|iphone|ipad|веб|приложение)(?:\s*[:·]\s*(.+))?$/i);
    if(label){
      const key=label[1].toLowerCase();
      const ok=key==='веб'?['pc','mobile'].includes(device):
        key==='приложение'?['android','ios'].includes(device):kitMatches(key,device);
      if(!label[2])keep=ok;
      if(ok)out.push(line);
      continue
    }
    if(isField){
      const title=heading.split(':')[0];
      keep=kitMatches(title,device);
      media=/^медиа/i.test(title)
    }
    if(keep&&(!media||isField||kitMatches(raw,device)))out.push(line)
  }
  return device==='android'||device==='ios'?kitMobileText(out):out.join('\n').trim()
}

export { kitDevices, kitVariant, kitTextOnly };
