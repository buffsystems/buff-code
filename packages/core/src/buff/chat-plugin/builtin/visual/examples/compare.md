```visual
<style>
  .vk-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; }
  .vk-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 8px; }
  .vk-facts { margin: 12px 0 0; }
  .vk-facts dt { color: var(--color-text-tertiary); font-size: 12px; }
  .vk-facts dd { margin: 0 0 8px; }
  .vk-facts dd:last-child { margin-bottom: 0; }
  .vk-rule { margin-top: 12px; }
</style>
<div class="vk-grid">
  <div class="ui-card"><div class="ui-card__content">
    <div class="vk-head"><strong>Созвон</strong><span class="ui-badge ui-badge--warn">срочное</span></div>
    <dl class="vk-facts">
      <dt>Когда</dt><dd>Спорный вопрос, ответ нужен сегодня</dd>
      <dt>Плюс</dt><dd>Быстро снимает разногласия</dd>
      <dt>Минус</dt><dd>Занимает всех в одно время</dd>
    </dl>
  </div></div>
  <div class="ui-card"><div class="ui-card__content">
    <div class="vk-head"><strong>Письмо</strong><span class="ui-badge ui-badge--neutral">по умолчанию</span></div>
    <dl class="vk-facts">
      <dt>Когда</dt><dd>Вопрос ясен, ответ подождёт</dd>
      <dt>Плюс</dt><dd>Каждый читает, когда удобно</dd>
      <dt>Минус</dt><dd>Долгая переписка вязнет</dd>
    </dl>
  </div></div>
  <div class="ui-card"><div class="ui-card__content">
    <div class="vk-head"><strong>Документ</strong><span class="ui-badge ui-badge--ok">надолго</span></div>
    <dl class="vk-facts">
      <dt>Когда</dt><dd>Решение затронет многих</dd>
      <dt>Плюс</dt><dd>Остаётся записью, к которой возвращаются</dd>
      <dt>Минус</dt><dd>Дольше готовить</dd>
    </dl>
  </div></div>
</div>
<div class="ui-callout ui-callout--info vk-rule"><div class="ui-callout__text">Начните с письма. Если после двух ответов спор остался — созвон, а итог запишите в документ.</div></div>
```
