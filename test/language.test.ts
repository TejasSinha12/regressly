import { describe, expect, it } from "vitest";
import { parseCheck, runCheck } from "../src/checks.js";
import { guessLanguage } from "../src/language.js";

const lang = (text: string) => guessLanguage(text).language;

describe("language", () => {
  it("tells common languages apart", () => {
    expect(lang("You can get a refund within 30 days, and the money goes back to your card.")).toBe("en");
    expect(lang("Puede pedir un reembolso en los 30 días siguientes a la compra.")).toBe("es");
    expect(lang("Vous pouvez demander un remboursement dans les 30 jours suivant l'achat.")).toBe("fr");
    expect(lang("Sie können die Rückerstattung innerhalb von 30 Tagen beantragen, das ist ganz einfach.")).toBe("de");
    expect(lang("Você pode pedir o reembolso em até 30 dias, e o valor volta para o seu cartão.")).toBe("pt");
    expect(lang("Puoi chiedere il rimborso entro 30 giorni dall'acquisto, ed è molto semplice.")).toBe("it");
    expect(lang("U kunt binnen 30 dagen een terugbetaling vragen, het is niet moeilijk.")).toBe("nl");
    expect(lang("आप 30 दिनों के भीतर रिफंड ले सकते हैं।")).toBe("hi");
    expect(lang("Вы можете вернуть деньги в течение 30 дней.")).toBe("ru");
    expect(lang("30日以内なら返金できます。")).toBe("ja");
    expect(lang("30天内可以退款。")).toBe("zh");
    expect(lang("30일 이내에 환불받을 수 있습니다.")).toBe("ko");
  });

  it("does not guess from too little", () => {
    expect(guessLanguage("OK")).toEqual({ script: "latin" });
    expect(guessLanguage("42 !")).toEqual({});
  });

  it("works as a check", () => {
    const es = parseCheck({ language: "es" }, "t");
    expect(runCheck(es, "Puede pedir un reembolso en los 30 días.").pass).toBe(true);
    expect(runCheck(es, "You can get a refund within 30 days of purchase.").reason).toBe("answer looks like English (en), not Spanish (es)");
    expect(runCheck(es, "Gracias").pass).toBe(true);
    expect(runCheck(es, "धन्यवाद").reason).toBe("answer looks like Hindi (hi), not Spanish (es)");
    expect(runCheck(parseCheck({ language: ["hi", "en"] }, "t"), "Thanks, you can return it.").pass).toBe(true);
    expect(() => parseCheck({ language: "english" }, "t")).toThrow(/Known: en, es/);
  });
});

describe("languages of India", () => {
  it("are told apart by their scripts", () => {
    expect(["আপনি টাকা ফেরত পাবেন।", "பணம் திரும்பக் கிடைக்கும்.", "మీ డబ్బు తిరిగి వస్తుంది.", "તમને પૈસા પાછા મળશે.", "ਤੁਹਾਨੂੰ ਪੈਸੇ ਵਾਪਸ ਮਿਲਣਗੇ।", "ನಿಮ್ಮ ಹಣ ಹಿಂತಿರುಗುತ್ತದೆ.", "നിങ്ങളുടെ പണം തിരികെ ലഭിക്കും."].map(lang)).toEqual(["bn", "ta", "te", "gu", "pa", "kn", "ml"]);
    expect(runCheck(parseCheck({ language: "ta" }, "t"), "You can get your money back.").reason).toBe("answer looks like English (en), not Tamil (ta)");
  });
});

describe("languages that share a script", () => {
  it("Ukrainian is not Russian, and Urdu and Persian are not Arabic", () => {
    expect(["Ви можете повернути гроші протягом 30 днів, і це безкоштовно.", "Вы можете вернуть деньги.", "آپ 30 دن کے اندر رقم واپس لے سکتے ہیں۔", "شما می‌توانید پول خود را پس بگیرید.", "يمكنك استرداد أموالك خلال 30 يومًا."].map(lang)).toEqual(["uk", "ru", "ur", "fa", "ar"]);
    expect(runCheck(parseCheck({ language: "ar" }, "t"), "آپ 30 دن کے اندر رقم واپس لے سکتے ہیں۔").pass).toBe(false);
  });
});

describe("more languages in Latin letters", () => {
  it("tells them from each other and from their neighbors", () => {
    expect(
      [
        "Możesz zwrócić produkt w ciągu 30 dni i nie ma to żadnych kosztów.",
        "Ürünü 30 gün içinde iade edebilirsiniz ve bu ücretsiz bir işlem.",
        "Anda bisa meminta pengembalian dana dalam 30 hari dan itu gratis.",
        "Bạn có thể được hoàn tiền trong 30 ngày và không mất phí.",
        "Du kan få pengarna tillbaka inom 30 dagar och det är gratis.",
        "U kunt binnen 30 dagen een terugbetaling vragen, het is niet moeilijk.",
        "Você pode pedir o reembolso em até 30 dias, e o valor volta para o seu cartão.",
        "Vous pouvez demander un remboursement dans les 30 jours suivant l'achat.",
      ].map(lang),
    ).toEqual(["pl", "tr", "id", "vi", "sv", "nl", "pt", "fr"]);
  });
});

describe("answers with code or links", () => {
  it("are judged by their sentences", () => {
    expect(lang("请运行下面的代码：\n```js\nconst total = items.reduce((sum, item) => sum + item.price, 0); // the sum of all the items in the cart\n```\n然后重试。")).toBe("zh");
    expect(lang("詳しくは https://example.com/help/returns-and-refunds-policy をご覧ください。")).toBe("ja");
    expect(lang("El área está aquí y puede ver los datos.".normalize("NFD"))).toBe("es");
  });
});

describe("the languages of the north", () => {
  const texts = {
    da: "Du kan få pengene tilbage inden for 30 dage, hvis du ikke er tilfreds med varen.",
    no: "Du kan få pengene tilbake innen 30 dager hvis du ikke er fornøyd med varen, og det koster ikke noe å sende den.",
    fi: "Voit saada rahasi takaisin 30 päivän sisällä, jos et ole tyytyväinen tuotteeseen, ja palautus on ilmainen.",
    sv: "Du kan få pengarna tillbaka inom 30 dagar om du inte är nöjd med varan, och det är gratis.",
  };

  it("are told apart", () => {
    for (const [code, text] of Object.entries(texts)) expect([code, lang(text)]).toEqual([code, code]);
    expect(runCheck(parseCheck({ language: "sv" }, "t"), texts.da).reason).toBe("answer looks like Danish (da), not Swedish (sv)");
  });

  it("do not guess when Danish and Norwegian are the same", () => {
    expect(guessLanguage("Det er en god og billig vare.")).toEqual({ script: "latin" });
  });
});

it("knows Czech, Romanian and Hungarian from their neighbors", () => {
  const texts = {
    cs: "Zboží můžete vrátit do 30 dnů a peníze vám pošleme zpět, je to zdarma.",
    ro: "Puteți returna produsul în 30 de zile și vă primiți banii înapoi, dacă nu sunteți mulțumit.",
    hu: "A terméket 30 napon belül visszaküldheti, és ha nem elégedett, visszakapja az árát.",
    pl: "Możesz zwrócić produkt w ciągu 30 dni i nie ma to żadnych kosztów.",
    it: "Puoi chiedere il rimborso entro 30 giorni dall'acquisto, ed è molto semplice.",
    es: "Puede pedir un reembolso en los 30 días siguientes a la compra.",
  };
  for (const [code, text] of Object.entries(texts)) expect([code, lang(text)]).toEqual([code, code]);
});

it("knows Marathi from Hindi, which has the same letters", () => {
  expect(lang("तुम्ही ३० दिवसांच्या आत परतावा मागू शकता आणि ते मोफत आहे.")).toBe("mr");
  expect(lang("आप 30 दिनों के भीतर पैसे वापस ले सकते हैं और यह मुफ़्त है, कोई शुल्क नहीं।")).toBe("hi");
  expect(runCheck(parseCheck({ language: "hi" }, "t"), "तुमच्या खात्यात पैसे जमा होतील.").reason).toBe("answer looks like Marathi (mr), not Hindi (hi)");
});
