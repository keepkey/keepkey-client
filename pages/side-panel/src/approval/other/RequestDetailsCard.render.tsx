import { ChakraProvider } from '@chakra-ui/react';
import { renderToStaticMarkup } from 'react-dom/server';
import RequestDetailsCard from './RequestDetailsCard';

export const renderRequestDetails = (transaction: Parameters<typeof RequestDetailsCard>[0]['transaction']) =>
  renderToStaticMarkup(
    <ChakraProvider>
      <RequestDetailsCard transaction={transaction} />
    </ChakraProvider>,
  );
