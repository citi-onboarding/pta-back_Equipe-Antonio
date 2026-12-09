import {
  businessDaysBetween,
  todayInRecife,
  type CivilDate,
} from "../../shared/time/business-date.js";
import type { NoticesResponse } from "./notices.schemas.js";

export type NoticesViewer =
  | { role: "MANAGER" }
  | { role: "FINANCE" }
  | { role: "SELLER"; userId: string };

export interface ContractNoticeSource {
  number: string;
  customer: { code: string; companyName: string };
  noticeDeadline: CivilDate;
  situation: "notify_by" | "notice_overdue";
}

interface FinanceNoticeSource {
  id: string;
  companyName: string;
  seller: string;
  totalCents: number;
  forwardedAt: Date;
}

type Notice = NoticesResponse["notices"][number];
interface RankedNotice {
  sourceId: string;
  notice: Notice;
}

interface NoticesReaders {
  contracts(
    viewer: Exclude<NoticesViewer, { role: "FINANCE" }>,
    asOf: CivilDate,
  ): Promise<ContractNoticeSource[]>;
  finance(): Promise<FinanceNoticeSource[]>;
}

const currency = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});

function formatCivilDate(date: CivilDate): string {
  return date.split("-").reverse().join("/");
}

function customerPath(code: string): string {
  if (
    code === "." ||
    code === ".." ||
    code.includes("%2F") ||
    code.length < 1 ||
    code.length > 64
  ) {
    return "/clientes";
  }
  return `/clientes/${encodeURIComponent(code)}`;
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

export function createNoticesService(readers: NoticesReaders, now: () => Date) {
  return {
    async list(viewer: NoticesViewer): Promise<NoticesResponse> {
      const asOf = todayInRecife(now());
      const [contracts, orders] = await Promise.all([
        viewer.role === "FINANCE" ? [] : readers.contracts(viewer, asOf),
        viewer.role === "SELLER" ? [] : readers.finance(),
      ]);
      const notices: RankedNotice[] = contracts.map(
        ({ number, customer, noticeDeadline, situation }) => {
          const overdue = situation === "notice_overdue";
          const deadline = formatCivilDate(noticeDeadline);
          return {
            sourceId: number,
            notice: {
              kind: overdue ? "contract_notice_overdue" : "contract_notice",
              title: overdue
                ? "Prazo de aviso vencido"
                : "Prazo de aviso de contrato",
              detail: overdue
                ? `Contrato ${number} de ${customer.companyName}: o prazo de aviso venceu em ${deadline}.`
                : `Contrato ${number} de ${customer.companyName}: avisar até ${deadline}.`,
              referenceDate: noticeDeadline,
              link:
                viewer.role === "SELLER"
                  ? customerPath(customer.code)
                  : "/contratos",
            },
          };
        },
      );
      for (const order of orders) {
        const entryDate = todayInRecife(order.forwardedAt);
        if (businessDaysBetween(entryDate, asOf) <= 1) continue;
        notices.push({
          sourceId: order.id,
          notice: {
            kind: "order_waiting_finance",
            title: "Pedido aguardando o financeiro",
            detail: `Pedido de ${currency.format(order.totalCents / 100)} de ${order.companyName}, vendedor ${order.seller}, aguarda o financeiro desde ${formatCivilDate(entryDate)}.`,
            referenceDate: entryDate,
            link: `/pedidos/${encodeURIComponent(order.id)}`,
          },
        });
      }
      notices.sort(
        (left, right) =>
          compareText(left.notice.referenceDate, right.notice.referenceDate) ||
          compareText(left.notice.kind, right.notice.kind) ||
          compareText(left.sourceId, right.sourceId),
      );
      return { asOf, notices: notices.map(({ notice }) => notice) };
    },
  };
}
