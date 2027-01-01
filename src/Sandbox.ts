/**
 * Sandbox router: loads the spec bundle, resolves the method contract,
 * validates requests against the input DVO, applies workflow state
 * effects, and replays scenario contracts.
 */
import { loadBundle, type Bundle } from "./loadBundle.ts";
import { EpisodeState, IDENTIFIER_NAMES } from "./EpisodeState.ts";
import { RulesLayer } from "./RulesLayer.ts";
import {
  readUtsMaterials,
  trackedMaterialsOf,
  writeUtsMaterials,
  type UtsMaterial,
} from "./UtsMaterials.ts";

export interface CallResult {
  sonucKodu: string;
  sonucMesaji: string;
  [key: string]: unknown;
}

export interface WorkflowStepResult {
  stepId: string;
  result: CallResult;
}

type Method = Record<string, unknown>;
type DvoField = Record<string, unknown>;

/** Readable labels for entity names surfaced in read-precondition errors. */
const READ_LABELS: Record<string, string> = {
  takip: "Takip",
  serviceRecord: "Hizmet kaydi",
  patientAdmission: "Hasta basvurusu",
  invoiceRecord: "Fatura",
  utsKesinlestirme: "UTS kesinlestirmesi",
};

/**
 * Scenario-contract-specific precondition codes: when a bundle scenario
 * pins a distinct SANDBOX_* code for a (method, missing entity) pair
 * (sandbox PRD §15.4), that contract wins over the generic SANDBOX_1001.
 */
const PRECONDITION_CODES: Record<string, Record<string, CallResult>> = {
  "medula.hastane.fatura-kayit.fatura-kayit": {
    serviceRecord: {
      sonucKodu: "SANDBOX_2001",
      sonucMesaji: "Kayitli hizmet bulunamadi.",
    },
  },
};

/**
 * Methods whose submitted request a later read echoes back: the value
 * names the snapshot the episode keeps of the call (EpisodeState).
 */
const SNAPSHOT_METHODS: Record<string, string> = {
  "medula.hastane.hasta-kabul.hasta-kabul": "admission",
  "medula.hastane.fatura-kayit.fatura-kayit": "invoice",
};

const TAKIP_UPDATE = "medula.hastane.hasta-kabul.update-tedavi-tipi";

/** The ÜTS confirmation service and its cancellation (spec v0.20.0). */
const UTS_CONFIRM = "medula.hastane.fatura-kayit.uts-kullanim-kesinlestirme";
const UTS_CANCEL =
  "medula.hastane.fatura-kayit.uts-kullanim-kesinlestirme-iptal";

const text = (value: unknown): string =>
  typeof value === "string" || typeof value === "number" ? String(value) : "";

export class Sandbox {
  private bundle: Bundle;
  private state: EpisodeState;
  private rules: RulesLayer;

  constructor(bundle: Bundle, state: EpisodeState) {
    this.bundle = bundle;
    this.state = state;
    this.rules = new RulesLayer(bundle.rules);
  }

  call(
    methodId: string,
    request: Record<string, unknown>,
    scenarioId?: string,
  ): CallResult {
    const method = this.resolveMethod(methodId);
    if (!method) throw new Error(`unknown method: ${methodId}`);

    if (scenarioId) return this.replayScenario(scenarioId, this.state);

    // 1. Validate required input fields against the input DVO.
    const inputDvoId = this.resolveInputDvoId(method);
    if (inputDvoId) {
      const error = this.validateRequired(inputDvoId, request);
      if (error) return error;
    }

    // 2. Apply the bundle's rules layer for this method (state-transition
    //    and conditional-required-field rules; SANDBOX_1001 for missing
    //    takip state per PRD 15.2).
    const ruleError = this.rules.checkBefore(methodId, request, this.state);
    if (ruleError) return ruleError;

    // 3. Enforce read preconditions from state effects: every non-identifier
    //    name in `reads` must exist as an entity (service records and takips
    //    cannot be read or cancelled before they are created).
    const readError = this.checkReadPreconditions(method);
    if (readError) return this.cancellationRows(method, request, readError);

    // 3b. Match the ÜTS confirmation and its cancellation against the
    //     registered unit-tracked materials — all or nothing.
    const utsError = this.checkUtsKesinlestirme(method, request);
    if (utsError) return utsError;

    // 4. Simulate timeout when the request flags it (service-timeout scenario).
    if (request["simulateTimeout"] === true) {
      return {
        sonucKodu: "SANDBOX_TIMEOUT",
        sonucMesaji: "Servis zaman asimi simule edildi.",
      };
    }

    // 5. Apply workflow state effects and keep the request when a later
    //    read echoes it back.
    this.applyEffects(method);
    // A cancelled confirmation deletes the state; when another line of the
    // episode is still confirmed, the state stays.
    if (
      method["id"] === UTS_CANCEL &&
      readUtsMaterials(this.state).some((row) => row.confirmed)
    ) {
      this.state.applyCreates(["utsKesinlestirme"], []);
    }
    const snapshotKey = SNAPSHOT_METHODS[methodId];
    if (snapshotKey) this.state.record(snapshotKey, request);

    // 6. Build the success response from the generated identifiers.
    return this.buildSuccessResponse(method, request);
  }

  /**
   * Runs a bundle workflow end-to-end: resolves the step order from the
   * spec, injects state identifiers into each step request (explicit
   * request fields win), and stops the chain at the first failing step.
   */
  runWorkflow(
    workflowId: string,
    requests: Record<string, Record<string, unknown>>,
  ): WorkflowStepResult[] {
    const workflow = this.bundle.workflows.find(
      (w: Method) => w["id"] === workflowId,
    );
    if (!workflow) throw new Error(`unknown workflow: ${workflowId}`);
    const steps = (workflow["steps"] as Array<Method>) ?? [];
    const results: WorkflowStepResult[] = [];
    for (const step of steps) {
      const stepId = step["id"] as string;
      const unmet = ((step["requires"] as string[]) ?? []).find(
        (name) =>
          !this.state.entities.has(name) && !this.state.identifiers.has(name),
      );
      if (unmet) {
        results.push({
          stepId,
          result: {
            sonucKodu: "SANDBOX_1001",
            sonucMesaji: `Workflow on kosulu saglanmiyor - ${unmet}`,
          },
        });
        break;
      }
      const request: Record<string, unknown> = {
        ...Object.fromEntries(this.state.identifiers),
        ...(requests[stepId] ?? {}),
      };
      const result = this.call(step["method"] as string, request);
      results.push({ stepId, result });
      if (result["sonucKodu"] !== "0000") break;
    }
    return results;
  }

  private resolveMethod(methodId: string): Method | undefined {
    return this.bundle.methods.find((m: Method) => m["id"] === methodId);
  }

  private resolveDvo(dvoId: string): Method | undefined {
    return this.bundle.dvos.find((d: Method) => d["id"] === dvoId);
  }

  private resolveInputDvoId(method: Method): string | null {
    const contract = method["contract"] as Record<string, unknown> | undefined;
    const inputDvo = contract?.["inputDvo"] as string | null | undefined;
    return inputDvo ?? null;
  }

  private validateRequired(
    dvoId: string,
    request: Record<string, unknown>,
  ): CallResult | null {
    const dvo = this.resolveDvo(dvoId);
    if (!dvo) return null;
    const fields = (dvo["fields"] as DvoField[]) ?? [];
    for (const f of fields) {
      if (f["required"] !== true) continue;
      const name = f["name"] as string;
      if (name in request && request[name] !== null) continue;
      // Linked-takip exception: hastaTCKimlikNo not required when takipNo is provided.
      if (name === "hastaTCKimlikNo" && "takipNo" in request) continue;
      return {
        sonucKodu: "SANDBOX_VALIDATION_ERROR",
        sonucMesaji: `Zorunlu alan eksik - ${name}`,
        missingFieldPath: name,
      };
    }
    return null;
  }

  private applyEffects(method: Method): void {
    const effects = method["stateEffects"] as
      Record<string, string[]> | undefined;
    if (!effects) return;
    this.state.applyCreates(
      effects["creates"] ?? [],
      effects["generates"] ?? [],
    );
    this.state.applyDeletes(effects["deletes"] ?? []);
  }

  private checkReadPreconditions(method: Method): CallResult | null {
    const effects = method["stateEffects"] as
      Record<string, string[]> | undefined;
    const reads = effects?.["reads"] ?? [];
    const methodId = method["id"] as string;
    for (const name of reads) {
      if (IDENTIFIER_NAMES.has(name)) continue;
      if (this.state.entities.has(name)) continue;
      const override = PRECONDITION_CODES[methodId]?.[name];
      if (override) return override;
      return {
        sonucKodu: "SANDBOX_1001",
        sonucMesaji: `${READ_LABELS[name] ?? name} bulunamadi.`,
      };
    }
    return null;
  }

  /**
   * The ÜTS confirmation (spec v0.20.0) against the episode's registered
   * unit-tracked materials. The confirmation is all-or-nothing: every
   * requested (takip, service line) must be registered, otherwise nothing
   * is confirmed and one failed-service row per missing line is returned
   * (Tablo 4.2.1.n, s.235). A cancellation names a notification number
   * only; when two registered lines share it, the notification was sent
   * with another service line and cannot be cancelled yet (0966, s.44) —
   * the message names the second line, the one the request does not
   * describe.
   */
  private checkUtsKesinlestirme(
    method: Method,
    request: Record<string, unknown>,
  ): CallResult | null {
    const rows = readUtsMaterials(this.state);
    if (method["id"] === UTS_CONFIRM) {
      const lines = request["utsKesinlestirmeKayitMalzemeDVO"];
      const requested = Array.isArray(lines)
        ? (lines as Array<Record<string, unknown>>)
        : [];
      const matches = (line: Record<string, unknown>, row: UtsMaterial) =>
        text(line["takipNo"]) === row.takipNo &&
        text(line["hizmetSunucuRefNo"]) === row.hizmetSunucuRefNo;
      const failed = requested.filter(
        (line) => !rows.some((row) => matches(line, row)),
      );
      if (failed.length > 0) {
        const message = (ref: string): string =>
          `Kayitli malzeme bulunamadi - ${ref}`;
        return {
          sonucKodu: "SANDBOX_5001",
          sonucMesaji: message(
            failed.map((line) => text(line["hizmetSunucuRefNo"])).join(", "),
          ),
          hataliIslemBilgisiDVO: failed.map((line) => ({
            hataKodu: "SANDBOX_5001",
            hataMesaji: message(text(line["hizmetSunucuRefNo"])),
            hizmetSunucuRefNo: line["hizmetSunucuRefNo"] ?? null,
          })),
        };
      }
      writeUtsMaterials(
        this.state,
        rows.map((row) =>
          requested.some((line) => matches(line, row))
            ? { ...row, confirmed: true }
            : row,
        ),
      );
      return null;
    }
    if (method["id"] === UTS_CANCEL) {
      const id = text(request["kullanimBildirimID"]);
      const sharing = rows.filter((row) => row.kullanimBildirimID === id);
      if (sharing.length === 0) {
        return {
          sonucKodu: "SANDBOX_5001",
          sonucMesaji: `Kullanim bildirimi bulunamadi - ${id}`,
        };
      }
      if (sharing.length > 1) {
        return {
          sonucKodu: "0966",
          sonucMesaji:
            "Göndermiş olduğunuz kullanım bildirimi, hizmet sunucu " +
            `referans numarası ${sharing[1]?.hizmetSunucuRefNo ?? ""} olan ` +
            "işlem ile beraber gönderilmiştir. Önce bu işlemi silmelisiniz.",
        };
      }
      writeUtsMaterials(
        this.state,
        rows.map((row) =>
          row.kullanimBildirimID === id ? { ...row, confirmed: false } : row,
        ),
      );
      return null;
    }
    return null;
  }

  /**
   * Guide s.48: the material rows that carry a Kullanım Bildirim ID were
   * notified to the ÜTS and need confirmation before the invoice (0963).
   * A line registered again under the same reference replaces its earlier
   * row — unconfirmed, as a new notification is; the rows of earlier
   * registrations are kept.
   */
  private recordUtsMaterials(request: Record<string, unknown>): void {
    const fresh = trackedMaterialsOf(request);
    if (fresh.length === 0) return;
    const kept = readUtsMaterials(this.state).filter(
      (row) =>
        !fresh.some(
          (line) =>
            line.takipNo === row.takipNo &&
            line.hizmetSunucuRefNo === row.hizmetSunucuRefNo,
        ),
    );
    writeUtsMaterials(this.state, [...kept, ...fresh]);
  }

  /**
   * Tablo 4.2.5.c (s.248): one row per unit-tracked material of the
   * patient — the identity column echoes the queried tckNo and the state
   * column reads E once confirmed, H otherwise. With nothing registered
   * one sample row is answered, as the other search services do.
   */
  private utsKayitRows(
    request: Record<string, unknown>,
  ): Array<Record<string, unknown>> {
    const tckNo = text(request["tckNo"]);
    const tesis = request["saglikTesisKodu"];
    const rows = readUtsMaterials(this.state);
    if (rows.length === 0) {
      return [
        {
          kullanimBildirimID: "SYNTHETIC_KULLANIM_BILDIRIM_000001",
          saglikTesisKodu: typeof tesis === "number" ? tesis : null,
          TCKimlikNo: tckNo,
          seriNo: "SYNTHETIC_SERI_000001",
          lotNo: "SYNTHETIC_LOT_000001",
          hizmetSunucuReferansNo: "SYNTHETIC_MALZEME_REF_000001",
          takipNo:
            this.state.identifiers.get("takipNo") ?? "SYNTHETIC_TAKIPNO_000001",
          durum: "H",
        },
      ];
    }
    return rows.map((row) => ({
      kullanimBildirimID: row.kullanimBildirimID,
      saglikTesisKodu: row.saglikTesisKodu,
      TCKimlikNo: tckNo,
      seriNo: row.seriNo,
      lotNo: row.lotNo,
      hizmetSunucuReferansNo: row.hizmetSunucuRefNo,
      takipNo: row.takipNo,
      durum: row.confirmed ? "E" : "H",
    }));
  }

  /**
   * Tablo 4.3.2.c (s.243-244): when invoices cannot be cancelled, the
   * response carries one FaturaIptalHataliKayitDVO row per delivery number.
   * The sandbox cancels all-or-nothing, so the rows appear when none of the
   * requested invoices exists.
   */
  private cancellationRows(
    method: Method,
    request: Record<string, unknown>,
    error: CallResult,
  ): CallResult {
    if (method["id"] !== "medula.hastane.fatura-kayit.fatura-iptal") {
      return error;
    }
    const numbers = request["faturaTeslimNo"];
    const requested = Array.isArray(numbers)
      ? numbers
      : numbers === undefined || numbers === null
        ? []
        : [numbers];
    if (requested.length === 0) return error;
    return {
      ...error,
      hataliKayitlar: requested.map((faturaTeslimNo) => ({
        hataKodu: error.sonucKodu,
        hataMesaji: error.sonucMesaji,
        faturaTeslimNo,
      })),
    };
  }

  private buildSuccessResponse(
    method: Method,
    request: Record<string, unknown>,
  ): CallResult {
    const response: CallResult = {
      sonucKodu: "0000",
      sonucMesaji: "Islem basari ile tamamlandi.",
    };
    for (const [key, value] of this.state.identifiers) {
      response[key] = value;
    }
    // Echo the caller's identifiers so responses are self-contained.
    for (const key of ["takipNo", "hastaBasvuruNo", "saglikTesisKodu"]) {
      if (key in request) response[key] = request[key];
    }
    // Output DVO composites, keyed by the contract's output DVO.
    const contract = method["contract"] as Record<string, unknown> | undefined;
    const outputDvo = contract?.["outputDvo"] as string | undefined;
    if (outputDvo === "ProvizyonCevapDVO") {
      const takipNo = this.state.identifiers.get("takipNo") ?? "";
      const basvuruNo = this.state.identifiers.get("hastaBasvuruNo") ?? "";
      response["takipler"] = [
        {
          takipNo,
          takipTipi: "N",
          takipDurumu: "0",
          hastaBasvuruNo: basvuruNo,
        },
      ];
      // Tablo 4.1.1.c (s.162-164): the patient composite — enum-bound
      // columns echo the request, name columns stay synthetic.
      response["hastaBilgileri"] = this.patientComposite(request);
      // Tablo 4.1.1.b.1 (s.161): the latest forensic / traffic-accident /
      // work-accident provision — one row when this request carries a case
      // date, none for a plain admission; its columns echo the request.
      const echo = (key: string): unknown => {
        const value = request[key];
        return typeof value === "string" || typeof value === "number"
          ? value
          : null;
      };
      response["sigortaliAdliGecmisi"] =
        typeof request["vakaTarihi"] === "string"
          ? [
              {
                tckNo: echo("hastaTCKimlikNo"),
                provTipi: echo("provizyonTipi"),
                provTarihi: echo("provizyonTarihi"),
                vakaTarihi: echo("vakaTarihi"),
                plakaNo: echo("plakaNo"),
                vakaIl: echo("vakaIl"),
                vakaIlce: echo("vakaIlce"),
              },
            ]
          : [];
    }
    if (outputDvo === "HizmetKayitCevapDVO") {
      response["hataliKayitlar"] = [];
      const rows = this.registeredIslemler(request);
      response["islemBilgileri"] = rows;
      // The invoice echoes these lines back as its IslemDetayDVO rows.
      this.state.record("serviceLines", { rows });
      this.recordUtsMaterials(request);
      // Consumers (identifier adoption) read the top-level field; keep it
      // consistent with the composed rows when service lines exist.
      const last = (
        rows[rows.length - 1] as Record<string, unknown> | undefined
      )?.["islemSiraNo"];
      if (typeof last === "string") {
        response["islemSiraNo"] = last;
      }
    }
    if (outputDvo === "TaahhutCevapDVO") {
      // Tablo 4.7.1.b (s.322): taahhutCikti is a byte[] PDF attachment —
      // the sandbox ships a deterministic placeholder, not an empty array.
      response["taahhutCikti"] = ["SYNTHETIC_PDF_TAAHHUT_CIKTI"];
    }
    if (outputDvo === "IlacAraCevapDVO") {
      // Tablo 4.5.4.c (s.287): one sample drug row echoing the barkod.
      response["ilaclar"] = [
        {
          barkod:
            typeof request["barkod"] === "string" ? request["barkod"] : null,
          ilacAdi: "SYNTHETIC_ILAC_ADI",
        },
      ];
    }
    if (outputDvo === "DoktorAraCevapDVO") {
      // Tablo 4.5.2.c (s.285): one sample physician row echoing the tescilNo.
      response["doktorlar"] = [
        {
          drAdi: "SYNTHETIC_DR_ADI",
          drSoyadi: "SYNTHETIC_DR_SOYADI",
          drDiplomaNo: "SYNTHETIC_DR_DIPLOMA_NO",
          drTescilNo:
            typeof request["drTescilNo"] === "string"
              ? request["drTescilNo"]
              : null,
        },
      ];
    }
    if (outputDvo === "SaglikTesisiAraCevapDVO") {
      // Tablo 4.5.1.c (s.284): one sample facility row echoing the code.
      response["tesisler"] = [
        {
          tesisKodu:
            typeof request["tesisKodu"] === "number"
              ? request["tesisKodu"]
              : request["saglikTesisKodu"],
          tesisAdi:
            typeof request["saglikTesisAdi"] === "string"
              ? request["saglikTesisAdi"]
              : "SYNTHETIC_TESIS_ADI",
          tesisIlAdi: "SYNTHETIC_TESIS_IL",
          tesisIlceAdi: "SYNTHETIC_TESIS_ILCE",
        },
      ];
    }
    if (outputDvo === "TakipAraCevapDVO") {
      // Tablo 4.1.2.b (s.286): one sample tracking row — the episode's
      // takip snapshot when one exists, deterministic placeholders otherwise.
      const takipNo =
        this.state.identifiers.get("takipNo") ?? "SYNTHETIC_TAKIPNO_000001";
      const basvuruNo =
        this.state.identifiers.get("hastaBasvuruNo") ??
        "SYNTHETIC_HASTABASVURUNO_000001";
      response["takipler"] = [
        {
          takipNo,
          takipTipi: "N",
          takipDurumu: "0",
          hastaBasvuruNo: basvuruNo,
        },
      ];
    }
    if (outputDvo === "BasvuruTakipOkuCevapDVO") {
      // Tablo 4.1.7.c: the takip list of the read application.
      response["basvuruTakip"] = [
        {
          takipNo:
            this.state.identifiers.get("takipNo") ?? "SYNTHETIC_TAKIPNO_000001",
          takipFaturaDurumu: "0",
        },
      ];
    }
    if (outputDvo === "HastaYatisOkuCevapDVO") {
      // Tablo 4.1.6.c: one sample hospitalization row.
      response["basvuruYatisBilgileri"] = [
        {
          baslangicTarihi: "01.11.2026",
          bitisTarihi: "01.12.2026",
          durum: "0",
        },
      ];
    }
    if (outputDvo === "KemikIligiTCIleOkuCevapDVO") {
      // Tablo 4.1.19.b: one sample bone-marrow admission row echoing the TC.
      response["kemikIligiCevapDVO"] = [
        {
          hastaTcNo:
            typeof request["tcNo"] === "string" ? request["tcNo"] : null,
          islemTarihi: "01.11.2026",
          islemKodu: "SYNTHETIC_ISLEM_KODU",
          aktifPasif: "1",
          bildirimNo: this.state.identifiers.get("bildirimNo") ?? 1,
          sonucKodu: "0000",
          sonucMesaji: "Islem basari ile tamamlandi.",
        },
      ];
    }
    if (outputDvo === "YesilKartliSevkliHastaCevapDVO") {
      // Tablo 4.1.12.c: one sample referral row.
      response["yesilKartliHastaSevkBilgileriDVO"] = [
        {
          sevkEdilenBransKodu: "1",
          sevkEdenTesisKodu: 1,
          sevkEdilmeTarihi: "01.11.2026",
          takipNo:
            this.state.identifiers.get("takipNo") ?? "SYNTHETIC_TAKIPNO_000001",
        },
      ];
    }
    if (outputDvo === "FaturaOkuCevapDVO") {
      // s.245: delivery numbers echo back as an array, plus one sample
      // invoice-detail row (Tablo 4.3.3.c, s.245-246).
      const teslim =
        typeof request["faturaTeslimNo"] === "string"
          ? request["faturaTeslimNo"]
          : null;
      response["faturaTeslimNo"] = teslim ? [teslim] : [];
      response["faturaDetaylari"] = [
        {
          aciklama: null,
          protokolNo: null,
          taburcuKodu: null,
          takipNo:
            this.state.identifiers.get("takipNo") ?? "SYNTHETIC_TAKIPNO_000001",
          takipToplamTutar: 0,
          islemDetaylari: [],
        },
      ];
    }
    if (outputDvo === "EKDSBelgeGerekenTakipCevapDVO") {
      // Tablo 4.1.22.c (s.188): one sample document-required row — evrakID
      // echoes the queried period document, the identity columns stay
      // synthetic and each row carries its own result pair.
      response["ekdsBelgeGerekenTakipDVO"] = [
        {
          siraNo: 1,
          dogrulananTCKimlikNo: "SYNTHETIC_TC_000000001",
          dogrulamaSaati: "10:30",
          dogrulamaTarihi: "01.12.2026",
          araciTCKimlikNo: "SYNTHETIC_TC_000000002",
          dogrulayanTCKimlikNo: "SYNTHETIC_TC_000000003",
          dogrulamaYontemi: "SYNTHETIC_EKDS_YONTEMI",
          brans: "1",
          takipReceteNo:
            this.state.identifiers.get("takipNo") ?? "SYNTHETIC_TAKIPNO_000001",
          evrakID:
            typeof request["evrakID"] === "number" ? request["evrakID"] : null,
          bkdsBelgeYuklendi: "SYNTHETIC_EKDS_BELGE_DURUMU",
          sonucKodu: "0000",
          sonucMesaji: "Islem basari ile tamamlandi.",
        },
      ];
    }
    if (outputDvo === "UtsKesinlestirmeSorguCevapDVO") {
      response["utsKesinlestirmeKayitDVO"] = this.utsKayitRows(request);
    }
    if (outputDvo === "TakipDVO") {
      // Tablo 4.1.2.b (s.165-168): the tracking record of the episode —
      // every column of the table, composed from the admission and invoice
      // snapshots and the generated identifiers.
      Object.assign(response, this.takipRecord(method, request));
    }
    if (outputDvo === "FaturaCevapDVO") {
      // Tablo 4.3.1.b (s.241): a saved invoice carries no erroneous record,
      // and its detail is one FaturaDetayDVO row per takip (Tablo 4.3.1.e)
      // with the registered service lines as IslemDetayDVO rows (4.3.1.f).
      // The sandbox has no pricing engine: the GSS-calculated amounts are 0.
      response["hataliKayitlar"] = [];
      const lines = (this.state.snapshot("serviceLines")["rows"] ??
        []) as Array<Record<string, unknown>>;
      response["faturaDetaylari"] = [
        {
          takipNo: this.state.identifiers.get("takipNo") ?? null,
          takipToplamTutar: 0,
          islemDetaylari: lines.map((line) => ({
            islemSiraNo: line["islemSiraNo"] ?? null,
            islemTutari: 0,
          })),
        },
      ];
    }
    this.composeFromOutputDvo(method, request, response);
    return response;
  }

  /**
   * Tablo 4.1.1.c (s.162-164): the patient composite, from the admission
   * request — enum-bound columns echo it, name columns stay synthetic.
   */
  private patientComposite(
    admission: Record<string, unknown>,
  ): Record<string, unknown> {
    const echo = (key: string): unknown => {
      const value = admission[key];
      return typeof value === "string" || typeof value === "number"
        ? value
        : null;
    };
    return {
      tcKimlikNo: echo("hastaTCKimlikNo"),
      ad: "SYNTHETIC_AD",
      soyad: "SYNTHETIC_SOYAD",
      cinsiyet: "E",
      dogumTarihi: "01.01.1990",
      sigortaliTuru: echo("sigortaliTuru"),
      devredilenKurum: echo("devredilenKurum"),
      katilimPayindanMuaf: "H",
      kapsamAdi: "SYNTHETIC_KAPSAM_ADI",
      ilaveUcrettenMuaf: "H",
    };
  }

  /**
   * Tablo 4.1.2.b (s.165-168): the tracking record the read and the
   * treatment-type update (4.1.9) return. The code and date columns echo
   * the admission request, the invoice columns fill once the episode is
   * invoiced, and the contact columns stay synthetic. The result pair,
   * takipNo, hastaBasvuruNo and the faturaTeslimNo identifier are already
   * on the response when this composes.
   */
  private takipRecord(
    method: Method,
    request: Record<string, unknown>,
  ): Record<string, unknown> {
    let admission = this.state.snapshot("admission");
    // 4.1.9: only the update sends a new treatment type on the read input.
    const yeni = request["yeniTedaviTipi"];
    if (
      method["id"] === TAKIP_UPDATE &&
      (typeof yeni === "number" || typeof yeni === "string")
    ) {
      admission = { ...admission, tedaviTipi: String(yeni) };
      this.state.record("admission", admission);
    }
    const text = (source: Record<string, unknown>, key: string) => {
      const value = source[key];
      return typeof value === "string" || typeof value === "number"
        ? String(value)
        : null;
    };
    const invoiced = this.state.identifiers.has("faturaTeslimNo");
    const newborn = admission["yeniDoganBilgisi"];
    const newbornRow =
      newborn !== null && typeof newborn === "object" && !Array.isArray(newborn)
        ? (newborn as Record<string, unknown>)
        : {};
    const admissionTesis = admission["saglikTesisKodu"];
    const requestTesis = request["saglikTesisKodu"];
    return {
      ilkTakipNo: null,
      takipTarihi: text(admission, "provizyonTarihi"),
      kayitTarihi: text(admission, "provizyonTarihi"),
      tesisKodu:
        typeof admissionTesis === "number"
          ? admissionTesis
          : typeof requestTesis === "number"
            ? requestTesis
            : null,
      bransKodu: text(admission, "bransKodu") ?? "SYNTHETIC_BRANSKODU",
      donorTCKimlikNo: text(admission, "donorTCKimlikNo"),
      takipTipi: text(admission, "takipTipi") ?? "N",
      tedaviTuru: text(admission, "tedaviTuru"),
      // 0 = payment not queried, 1 = queried — invoiced episodes only.
      takipDurumu: invoiced ? "1" : "0",
      proviyonTipi: text(admission, "provizyonTipi"),
      HastaBilgileri: this.patientComposite(admission),
      tedaviTipi: text(admission, "tedaviTipi"),
      faturaTeslimNo: this.state.identifiers.get("faturaTeslimNo") ?? null,
      sevkDurumu: "H",
      yeniDoganDogumTarihi: text(newbornRow, "dogumTarihi"),
      yeniDoganCocukSiraNo: text(newbornRow, "cocukSira"),
      istisnaiHal: text(admission, "istisnaiHal"),
      fatutaIptalHakki: invoiced ? 1 : null,
      faturaTarihi: invoiced
        ? text(this.state.snapshot("invoice"), "faturaTarihi")
        : null,
      // String(10) per the guide — ten zeros, never a real subscriber number.
      hastaTelefon: text(admission, "hastaTelefon") ?? "0000000000",
      hastaAdres: text(admission, "hastaAdres") ?? "SYNTHETIC_ADRES",
      kurumSevkTalepNo: text(admission, "kurumSevkTalepNo"),
      maluliyetSevkTarihi: text(admission, "maluliyetSevkTarihi"),
      ekdsYontemGerekce: text(admission, "ekdsYontemGerekce"),
    };
  }

  /** HizmetKayitGirisDVO's service-line arrays (guide §4.1.2.a). */
  private static readonly SERVICE_LINE_FIELDS = [
    "ameliyatveGirisimBilgileri",
    "digerIslemBilgileri",
    "disBilgileri",
    "ilacBilgileri",
    "konsultasyonBilgileri",
    "malzemeBilgileri",
    "tahlilBilgileri",
    "tetkikveRadyolojiBilgileri",
    "hastaYatisBilgileri",
    "kanBilgileri",
  ];

  /**
   * Guide s.235 (Tablo 4.2.1.m): one KayitliIslemBilgisiDVO row per
   * submitted service line — hizmetSunucuRefNo echoes the caller's
   * reference, islemSiraNo is freshly generated per row and the last
   * value stays on the session state.
   */
  private registeredIslemler(
    request: Record<string, unknown>,
  ): Array<Record<string, unknown>> {
    const rows: Array<Record<string, unknown>> = [];
    for (const field of Sandbox.SERVICE_LINE_FIELDS) {
      const entries = request[field];
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        if (
          entry === null ||
          typeof entry !== "object" ||
          Array.isArray(entry)
        ) {
          continue;
        }
        const refNo = (entry as Record<string, unknown>)["hizmetSunucuRefNo"];
        rows.push({
          hizmetSunucuRefNo: typeof refNo === "string" ? refNo : null,
          islemSiraNo: this.state.generate("islemSiraNo"),
        });
      }
    }
    return rows;
  }

  /**
   * Generic composition for every group added after M4: walk the output
   * DVO contract and fill each field from generated identifiers, the
   * request echo, or a deterministic empty/default value. Special-cased
   * composites above run afterwards and win.
   */
  private composeFromOutputDvo(
    method: Method,
    request: Record<string, unknown>,
    response: CallResult,
  ): void {
    const contract = method["contract"] as Record<string, unknown> | undefined;
    const outputDvoId = contract?.["outputDvo"] as string | undefined;
    if (!outputDvoId || outputDvoId === "ProvizyonCevapDVO") return;
    if (outputDvoId === "HizmetKayitCevapDVO") return;
    // TaahhutCevapDVO is fully covered by the identifier loop plus the
    // special composite above (taahhutCikti PDF placeholder).
    if (outputDvoId === "TaahhutCevapDVO") return;
    const outputDvo = this.resolveDvo(outputDvoId);
    if (!outputDvo) return;
    const fields = (outputDvo["fields"] as DvoField[]) ?? [];
    for (const f of fields) {
      const name = f["name"] as string;
      const type = String(f["type"] ?? "string");
      if (name === "sonucKodu" || name === "sonucMesaji") continue;
      // Fields already composed (identifier loop, echo, special composites)
      // win — the generic defaults only fill what is still missing.
      if (name in response) continue;
      if (this.state.identifiers.has(name)) {
        response[name] = this.state.identifiers.get(name);
        continue;
      }
      if (
        name in request &&
        request[name] !== null &&
        request[name] !== undefined
      ) {
        response[name] = request[name];
        continue;
      }
      if (type === "array") {
        response[name] = [];
        continue;
      }
      if (type === "object") {
        response[name] = {};
        continue;
      }
      if (f["required"] === true) {
        if (type === "integer") response[name] = 1;
        else if (type === "decimal") response[name] = 1;
        else if (type === "boolean") response[name] = true;
        else response[name] = `SYNTHETIC_${name.toUpperCase()}`;
        continue;
      }
      response[name] = null;
    }
  }

  private replayScenario(scenarioId: string, state: EpisodeState): CallResult {
    const scenario = this.bundle.scenarios.find(
      (s: Method) => s["id"] === scenarioId,
    );
    if (!scenario) throw new Error(`unknown scenario: ${scenarioId}`);
    const expected = scenario["expected"] as Record<string, unknown>;
    const result = expected["result"] as Record<string, string>;
    const stateChanges = expected["stateChanges"] as
      Record<string, unknown> | undefined;
    // The replayed scenario's own method decides which identifiers the
    // step generates — a 9000-warning replay still produces takipNo, so
    // the episode can continue with the created takip state. Identifier
    // values generated by THIS replay are echoed on the response too
    // (guide s.143: "yine takip no dönecektir").
    const before = new Set(state.identifiers.keys());
    const method = this.bundle.methods.find(
      (m: Method) => m["id"] === scenario["method"],
    );
    const generates =
      ((method?.["stateEffects"] as Record<string, unknown> | undefined)?.[
        "generates"
      ] as string[] | undefined) ?? [];
    if (stateChanges && Array.isArray(stateChanges["creates"])) {
      state.applyCreates(
        stateChanges["creates"] as string[],
        Array.isArray(generates) ? generates : [],
      );
    }
    const response: CallResult = {
      sonucKodu: result["sonucKodu"],
      sonucMesaji: result["sonucMesaji"] ?? "",
    };
    for (const [key, value] of state.identifiers) {
      if (!before.has(key)) response[key] = value;
    }
    return response;
  }
}
