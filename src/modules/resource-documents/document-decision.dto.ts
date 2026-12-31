import { ResourceDocumentType } from "@prisma/client";
import { IsIn } from "class-validator";

export class DocumentDecisionDto {
  @IsIn([ResourceDocumentType.BACKGROUND_CHECK, ResourceDocumentType.RCR_PROOF])
  type!: ResourceDocumentType;

  @IsIn(["PENDING", "RECEIVED_OFFLINE", "WAIVED"])
  decision!: "PENDING" | "RECEIVED_OFFLINE" | "WAIVED";
}
