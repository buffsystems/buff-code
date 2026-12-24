/**
 * Чаты, в которых человек только что попросил о чём-то в этой консоли (#1261). Сервер сообщает
 * об открытом чате всем; переходит в него только та консоль, где его попросили, — вторая, с той
 * же перепиской на экране, остаётся на месте. Ход кончился — просьбы больше нет.
 */
const asked = new Set<string>()

export const markAskedHere = (sessionID: string) => void asked.add(sessionID)
export const forgetAskedHere = (sessionID: string) => void asked.delete(sessionID)
export const askedHere = (sessionID: string) => asked.has(sessionID)
