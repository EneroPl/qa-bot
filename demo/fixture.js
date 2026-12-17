export const owner = 101;
export const fixture = (id,offset) => {
  if (id === '800' && offset === undefined) {
    return {
      id:800, name:'Релиз v 0.9.0',status:{name:'В работе'},
      customFieldData:[{field:{id:153044,type:17},value:[
        {id:901,name:'Уведомления о переносе встреч в Инбоксе'},
        {id:902,name:'Фильтры календаря'},
      ]}],
    };
  }
  if (id === '901') return [
    {id:904,parent:{id:903},name:'Bug: дата на второй строке',description:'<p>Встреча без вложений</p>',status:{name:'В ретест'}},
    {id:903,parent:901,name:'Проверка уведомлений',status:{name:'В работе'}},
  ];
  if (id === '902') return [];
  throw Error('Unexpected test request');
};
