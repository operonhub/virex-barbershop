import { afterEach, describe, expect, it } from "vitest"
import { checkShopHours, DEFAULT_SHOP_HOURS, describeShopHours, setShopHours, shopHours } from "./hours"

describe("horario del local", () => {
  afterEach(() => setShopHours(DEFAULT_SHOP_HOURS))

  it("acepta abrir a las 9 o las 24 horas", () => {
    expect(checkShopHours({ days: [2, 3, 4, 5, 6], open: "09:00", close: "20:00" }).ok).toBe(true)
    expect(
      checkShopHours({
        days: [0, 1, 2, 3, 4, 5, 6],
        open: "00:00",
        close: "24:00",
      }).ok,
    ).toBe(true)
  })

  it("rechaza lo imposible", () => {
    expect(checkShopHours({ days: [], open: "09:00", close: "20:00" }).ok).toBe(false)
    expect(checkShopHours({ days: [2], open: "20:00", close: "09:00" }).ok).toBe(false)
    expect(checkShopHours({ days: [2], open: "09:03", close: "20:00" }).ok).toBe(false)
    expect(checkShopHours({ days: [2], open: "09:00", close: "24:05" }).ok).toBe(false)
  })

  it("setShopHours ignora un horario inválido", () => {
    setShopHours({ days: [], open: "x", close: "y" })
    expect(shopHours()).toEqual(DEFAULT_SHOP_HOURS)
    setShopHours({ days: [1, 2], open: "09:00", close: "21:00" })
    expect(shopHours().open).toBe("09:00")
  })

  it("lo describe en castellano", () => {
    expect(
      describeShopHours({
        days: [2, 3, 4, 5, 6],
        open: "09:00",
        close: "20:00",
      }),
    ).toBe("martes a sábado, de 09:00 a 20:00")
    expect(
      describeShopHours({
        days: [0, 1, 2, 3, 4, 5, 6],
        open: "00:00",
        close: "24:00",
      }),
    ).toBe("todos los días, de 00:00 a 24:00")
    expect(describeShopHours({ days: [1, 3, 5], open: "10:00", close: "18:00" })).toBe("lunes, miércoles y viernes, de 10:00 a 18:00")
  })
})
