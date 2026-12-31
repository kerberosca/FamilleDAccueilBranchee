import { ApiProperty } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import { IsString, MinLength } from "class-validator";

export class CreateConversationDto {
  @ApiProperty()
  @IsString()
  resourceProfileId!: string;

  @ApiProperty()
  @IsString()
  @Transform(({ value }) => typeof value === "string" ? value.trim() : value)
  @MinLength(1)
  initialMessage!: string;
}
