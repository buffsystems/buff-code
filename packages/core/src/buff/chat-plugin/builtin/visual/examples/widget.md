```visual
<style>
  .vw-panel { margin-top: 12px; }
  .vw-steps { margin: 12px 0 0; padding-left: 20px; }
  .vw-steps li { margin-bottom: 4px; }
  .vw-foot { margin-top: 12px; }
</style>
<div class="ui-segmented ui-segmented--3" role="group" aria-label="Способ заваривания">
  <button class="ui-segmented__item" data-id="press" aria-pressed="true">Френч-пресс</button>
  <button class="ui-segmented__item" data-id="filter" aria-pressed="false">Воронка</button>
  <button class="ui-segmented__item" data-id="pot" aria-pressed="false">Турка</button>
</div>
<div class="vw-panel" data-id="press" data-about="френч-пресс">
  <div class="ui-stat-grid">
    <div class="ui-stat"><div class="ui-stat__body"><div class="ui-stat__label">Помол</div><div class="ui-stat__value">крупный</div></div></div>
    <div class="ui-stat"><div class="ui-stat__body"><div class="ui-stat__label">Время</div><div class="ui-stat__value">4 мин</div></div></div>
  </div>
  <ol class="vw-steps">
    <li>Залейте кофе горячей водой и размешайте.</li>
    <li>Накройте крышкой, поршень не опускайте.</li>
    <li>Через четыре минуты медленно опустите поршень и сразу разлейте.</li>
  </ol>
</div>
<div class="vw-panel" data-id="filter" data-about="воронку" hidden>
  <div class="ui-stat-grid">
    <div class="ui-stat"><div class="ui-stat__body"><div class="ui-stat__label">Помол</div><div class="ui-stat__value">средний</div></div></div>
    <div class="ui-stat"><div class="ui-stat__body"><div class="ui-stat__label">Время</div><div class="ui-stat__value">3 мин</div></div></div>
  </div>
  <ol class="vw-steps">
    <li>Промойте бумажный фильтр горячей водой.</li>
    <li>Смочите кофе небольшой порцией воды и подождите полминуты.</li>
    <li>Доливайте воду по кругу тонкой струёй.</li>
  </ol>
</div>
<div class="vw-panel" data-id="pot" data-about="турку" hidden>
  <div class="ui-stat-grid">
    <div class="ui-stat"><div class="ui-stat__body"><div class="ui-stat__label">Помол</div><div class="ui-stat__value">в пыль</div></div></div>
    <div class="ui-stat"><div class="ui-stat__body"><div class="ui-stat__label">Время</div><div class="ui-stat__value">3 мин</div></div></div>
  </div>
  <ol class="vw-steps">
    <li>Залейте кофе холодной водой и размешайте.</li>
    <li>Грейте на слабом огне, не доводя до кипения.</li>
    <li>Снимите, как только пена поднимется к краю.</li>
  </ol>
</div>
<div class="vw-foot"><button class="ui-btn ui-btn--outline ui-btn--sm" id="vw-ask">Спросить подробнее про френч-пресс</button></div>
<script>
  var vwTabs = document.querySelectorAll('.ui-segmented__item')
  var vwPanels = document.querySelectorAll('.vw-panel')
  var vwAsk = document.getElementById('vw-ask')
  var vwAbout = 'френч-пресс'
  function vwShow(id) {
    vwTabs.forEach(function (tab) { tab.setAttribute('aria-pressed', String(tab.dataset.id === id)) })
    vwPanels.forEach(function (panel) {
      panel.hidden = panel.dataset.id !== id
      if (!panel.hidden) vwAbout = panel.dataset.about
    })
    vwAsk.textContent = 'Спросить подробнее про ' + vwAbout
  }
  vwTabs.forEach(function (tab) {
    tab.addEventListener('click', function () {
      vwShow(tab.dataset.id)
      buff.setState({ id: tab.dataset.id })
      buff.updateContext('В подборке способов заваривания открыта вкладка про ' + vwAbout)
    })
  })
  vwAsk.addEventListener('click', function () {
    buff.sendMessage('Расскажи подробнее про ' + vwAbout + ': пропорции кофе и воды и частые ошибки.')
  })
  if (buff.state && buff.state.id) vwShow(buff.state.id)
</script>
```
