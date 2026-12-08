import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, Res, UseGuards, UseInterceptors } from '@nestjs/common';
import type { Response } from 'express';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { TenantContextInterceptor } from '../common/interceptors/tenant-context.interceptor';
import { CurrentTenantContext } from '../common/decorators/current-tenant-context.decorator';
import type { TenantContext } from '../common/prisma/tenant-prisma.service';
import { StudentOrdersService } from './student-orders.service';
import { PlaceOrderRequestDto } from './dto/place-order.dto';
import { PaymentCancelledDto } from './dto/payment-cancelled.dto';
import { ListOrdersQueryDto } from './dto/list-orders-query.dto';
import type {
  OrderDetailResponse,
  OrderResponse,
  OrderWithPaymentSessionResponse,
  ProductForBrowsingResponse,
} from './student-orders.mapper';

/**
 * specs/006-student-browse-cart-checkout contracts/openapi.yaml —
 * /student/products, /student/orders*. `student` role only.
 */
@Controller()
@UseGuards(JwtAuthGuard, RolesGuard)
@UseInterceptors(TenantContextInterceptor)
@Roles('student')
export class StudentOrdersController {
  constructor(private readonly studentOrdersService: StudentOrdersService) {}

  @Get('student/products')
  listProducts(@CurrentTenantContext() ctx: TenantContext): Promise<ProductForBrowsingResponse[]> {
    return this.studentOrdersService.listProducts(ctx);
  }

  /** specs/008-my-orders-history-upcoming — `?view=upcoming|history` filters; omitted keeps 006's original unfiltered list. */
  @Get('student/orders')
  listOrders(
    @CurrentTenantContext() ctx: TenantContext,
    @Query() query: ListOrdersQueryDto,
  ): Promise<OrderResponse[]> {
    return this.studentOrdersService.listOrders(ctx, query.view);
  }

  /** 201 for a newly created order, 200 when an existing unresolved one was returned instead (FR-016). */
  @Post('student/orders')
  async placeOrder(
    @CurrentTenantContext() ctx: TenantContext,
    @Body() dto: PlaceOrderRequestDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<OrderWithPaymentSessionResponse> {
    const { order, created } = await this.studentOrdersService.placeOrder(ctx, dto);
    res.status(created ? HttpStatus.CREATED : HttpStatus.OK);
    return order;
  }

  @Get('student/orders/:orderId')
  getOrder(
    @CurrentTenantContext() ctx: TenantContext,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ): Promise<OrderDetailResponse> {
    return this.studentOrdersService.getOrder(ctx, orderId);
  }

  @Post('student/orders/:orderId/retry-payment')
  @HttpCode(HttpStatus.OK)
  retryPayment(
    @CurrentTenantContext() ctx: TenantContext,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ): Promise<OrderWithPaymentSessionResponse> {
    return this.studentOrdersService.retryPayment(ctx, orderId);
  }

  /**
   * The diner closed the Razorpay sheet without paying. Called from the
   * client's own catch block, so it is deliberately forgiving: 200 with
   * the order as it stands even when nothing changed, never a 409 the
   * caller could not act on.
   *
   * This cannot mark an order successful — only payment_pending ->
   * payment_cancelled — and a later success webhook still overrides it.
   */
  @Post('student/orders/:orderId/payment-cancelled')
  @HttpCode(HttpStatus.OK)
  markPaymentCancelled(
    @CurrentTenantContext() ctx: TenantContext,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    /* Optional diagnostics only — see PaymentCancelledDto. A client that
       sends no body at all (an older build, or a path with nothing to
       report) still works: every field is optional, so the global
       ValidationPipe accepts an empty object. */
    @Body() diagnostics: PaymentCancelledDto,
  ): Promise<OrderResponse> {
    return this.studentOrdersService.markPaymentCancelled(ctx, orderId, diagnostics);
  }

  /**
   * Diner-initiated cancellation inside ORDER_CANCELLATION_WINDOW_SECONDS.
   * 200, not 201 — nothing is created; the existing order changes state,
   * the same reason retryPayment above overrides its status code.
   *
   * No request body at all: the order is identified by the path and the
   * caller by their JWT, so there is nothing a client could usefully send
   * and nothing for it to get wrong.
   */
  @Post('student/orders/:orderId/cancel')
  @HttpCode(HttpStatus.OK)
  cancelOrder(
    @CurrentTenantContext() ctx: TenantContext,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ): Promise<OrderResponse> {
    return this.studentOrdersService.cancelOrder(ctx, orderId);
  }
}
