import { Controller, Get, Header, Query, Res, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { Response } from "express";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Public } from "../../common/decorators/public.decorator";
import { OptionalJwtAuthGuard } from "../../common/guards/optional-jwt-auth.guard";
import { JwtPayload } from "../../common/types/jwt-payload.type";
import { SearchResourcesDto } from "./dto/search-resources.dto";
import { SearchService } from "./search.service";

@ApiTags("search")
@Controller({ path: "search", version: "1" })
export class SearchController {
  constructor(private readonly searchService: SearchService) {}

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get("resources")
  @Header("Cache-Control", "private, no-store")
  async searchResources(
    @Query() query: SearchResourcesDto,
    @Res({ passthrough: true }) response: Response,
    @CurrentUser() user?: JwtPayload
  ) {
    response.vary("Authorization");
    return this.searchService.searchResources(query, user);
  }
}
