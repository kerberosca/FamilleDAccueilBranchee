import { PickType } from "@nestjs/swagger";
import { Equals, IsBoolean, IsInt, IsISO8601, IsObject, IsOptional, Matches, Max, Min } from "class-validator";
import { RegisterDto } from "./register.dto";

export class InviteAllyDraftDto extends PickType(RegisterDto, ["email"] as const) {}

export class ConfirmAllyDraftDto extends PickType(RegisterDto, ["password"] as const) {
  @Matches(/^[a-f0-9]{64}$/)
  token!: string;

  @Equals(true)
  acceptPolicy!: true;
}

export class SaveAllyDraftDto {
  @IsInt()
  @Min(1)
  @Max(7)
  step!: number;

  @IsBoolean()
  remindersAllowed!: boolean;

  @IsObject()
  payload!: Record<string, unknown>;

  @IsOptional()
  @IsISO8601()
  expectedUpdatedAt?: string;
}
