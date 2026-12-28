// Buff (#1296): что телефону, странице ссылки и веб-чату считать картинкой. По реестру типов чертёж
// AutoCAD, файл Photoshop и многое другое — тоже `image/…`, но нарисовать их нечем: на месте чертежа
// открывался пустой экран. Такой файл — документ: карточка, которую открывают в своей программе.

const PICTURE = /^image\/(png|apng|jpe?g|pjpeg|gif|webp|avif|svg\+xml|bmp|x-ms-bmp|x-icon|vnd\.microsoft\.icon|hei[cf](-sequence)?|tiff?)$/i
/** Картинки, которые рисует не всякий телефон и браузер: им копия нужна при любом размере. */
const RARE = /^image\/(hei[cf]|tiff?)/i

/** Тип файла для показа: `image/vnd.dxf` → `application/vnd.dxf`, настоящая картинка — как есть. */
export const shownType = (mime: string): string => {
  const type = mime.split(";")[0]!.trim()
  return /^image\//i.test(type) && !PICTURE.test(type) ? `application/${type.slice("image/".length)}` : mime
}

export const rarePicture = (mime: string): boolean => RARE.test(mime)
