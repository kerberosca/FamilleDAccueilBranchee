import { ApiPropertyOptional } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import { IsString, MaxLength, ValidateIf } from "class-validator";

export class FamilyCheckoutDto {
  @ApiPropertyOptional({ maxLength: 64, description: "Code promotionnel familial, si vous en possédez un." })
  @Transform(({ value }) => typeof value === "string" ? value.trim() : value)
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @MaxLength(64)
  promotionCode?: string;
}
