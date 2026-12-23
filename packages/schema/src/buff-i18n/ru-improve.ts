/** Русский каталог (#1237): передача чатов, чтобы улучшить модель. Те же слова в @buff/ui — `improve-words.ts`. */
export const improve = {
  "The Buff Code service is not running — chats are handed over through it.":
    "Служба Buff Code не запущена — чаты передаются через неё.",
  "The Buff Code service did not answer.": "Служба Buff Code не ответила.",
  "Help improve the model": "Помочь улучшить модель",
  // консоль: предложение
  "Will you help improve our model?": "Поможете улучшить нашу модель?",
  "Share your past chats: they teach the model to reason better and to work with tools. You decide which chats to send.":
    "Поделитесь прошлыми чатами: на них модель научится лучше рассуждать и работать с инструментами. Какие чаты отправить, решаете вы.",
  "We don’t use chats for training without your consent.":
    "Без вашего согласия мы не используем чаты для обучения.",
  "The chats you send are processed by a program; people don’t read them.":
    "Отправленные чаты обрабатывает программа, люди их не читают.",
  "Chats are sent whole, with attachments. Personal data and keys are masked automatically before training.":
    "Чаты уходят целиком, с вложениями. Перед обучением личные данные и ключи скрываются автоматически.",
  Share: "Поделиться",
  "Ask me later": "Спросить позже",
  "I won’t share": "Не буду делиться",
  "Thank you for using Buff": "Спасибо, что пользуетесь Buff",
  "We respect your choice and are glad to have you with us. If you change your mind, you can change this in the settings.":
    "Мы уважаем ваш выбор и рады, что вы с нами. Если передумаете, решение можно изменить в настройках.",
  "In the console the settings are /improve": "В консоли настройки открывает /improve",
  "Give the answer": "Ответить",
  // консоль: какие чаты отправить
  "Which chats to send": "Какие чаты отправить",
  "Untick the chats you don’t want to share.": "Снимите отметку с чатов, которыми не хотите делиться.",
  "Changed since sent": "Изменился после отправки",
  "Send {n} chat|Send {n} chats": "Отправить {n} чат|Отправить {n} чата|Отправить {n} чатов",
  "There are no new chats to send": "Новых чатов для отправки нет",
  "Send this chat?": "Отправить этот чат?",
  "Send this chat": "Отправить этот чат",
  "Send the chat": "Отправить чат",
  "It teaches the model to reason better and to work with tools.":
    "На нём модель научится лучше рассуждать и работать с инструментами.",
  "This chat has already been sent or is waiting to be sent": "Этот чат уже отправлен или ждёт отправки",
  // консоль: настройки
  "Send chats": "Отправить чаты",
  "Chats already sent and unchanged are not sent again": "Уже отправленные без изменений второй раз не уйдут",
  "Chats you sent": "Отправленные чаты",
  "Nothing has been sent yet": "Отправленных чатов пока нет",
  "Offer to share chats": "Предлагать поделиться чатами",
  "Once every {n} new chat|Once every {n} new chats":
    "Раз в {n} новый чат|Раз в {n} новых чата|Раз в {n} новых чатов",
  Sent: "Отправлен",
  "Sending…": "Отправляется…",
  "Sent {when}": "Отправлен {when}",
  "Not sent, next try {when}": "Не отправлен, повторим {when}",
  "{day} at {time}": "{day} в {time}",
  "Delete all": "Удалить всё",
  "The chats are deleted.": "Удалено.",
  "Delete all the chats you sent?": "Удалить все отправленные чаты?",
  "Delete the chat you sent?": "Удалить отправленный чат?",
  "We will erase our copies; your own chats stay where they are. If the model has already been trained on them, that cannot be undone.":
    "Мы сотрём их у себя, ваши чаты останутся на месте. Если модель уже обучилась на них, из неё эти данные не убрать.",
  "You are not signed in, so what you sent can only be deleted from the computer that sent it.":
    "Вы не вошли в аккаунт, поэтому удалить отправленное можно только с компьютера, откуда вы его отправили.",
} as const
